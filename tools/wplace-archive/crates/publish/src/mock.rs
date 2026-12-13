//! A bucket for tests (feature `mock`): `s3s-fs` on a loopback port, which checks request
//! signatures as R2 does and stores objects on disk, wrapped to record every request and to
//! refuse writes on demand, to interrupt an upload part-way.

use std::collections::BTreeMap;
use std::fs;
use std::sync::{Arc, Mutex};

use futures::TryStreamExt;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as ConnBuilder;
use object_store::path::Path as Key;
use object_store::{ObjectStore, ObjectStoreExt, PutPayload};
use s3s::dto::*;
use s3s::{S3, S3Request, S3Response, S3Result, s3_error};
use tempfile::{TempDir, tempdir};
use wpa_codec::pack::PackedManifest;

use crate::Bucket;
use crate::remote::{Remote, unpack};

const NAME: &str = "timelapse";

/// A request the bucket served.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Op {
    Put,
    CreateMultipart,
    UploadPart,
    CompleteMultipart,
    AbortMultipart,
    Get,
    Head,
    List,
    Delete,
}

impl Op {
    /// Whether R2 bills it as a Class A operation: writes and lists. Deletes and aborts are
    /// free.
    pub fn class_a(self) -> bool {
        matches!(
            self,
            Self::Put
                | Self::CreateMultipart
                | Self::UploadPart
                | Self::CompleteMultipart
                | Self::List
        )
    }
}

/// The requests served, in order: what each did and its key.
type Log = Arc<Mutex<Vec<(Op, String)>>>;

struct Recorder {
    fs: s3s_fs::FileSystem,
    log: Log,
    /// Writes left before refusing them; `None` accepts all.
    accept: Arc<Mutex<Option<usize>>>,
    /// Whether to refuse deletes.
    refuse_deletes: Arc<Mutex<bool>>,
}

impl Recorder {
    fn record(&self, op: Op, key: &str) -> S3Result<()> {
        if op == Op::Delete && *self.refuse_deletes.lock().unwrap() {
            return Err(s3_error!(AccessDenied, "the test refuses deletes"));
        }
        let write = matches!(op, Op::Put | Op::UploadPart | Op::CompleteMultipart);
        if let (true, Some(accept)) = (write, self.accept.lock().unwrap().as_mut()) {
            if *accept == 0 {
                return Err(s3_error!(AccessDenied, "the test interrupts the upload"));
            }
            *accept -= 1;
        }
        self.log.lock().unwrap().push((op, key.to_owned()));
        Ok(())
    }
}

#[async_trait::async_trait]
impl S3 for Recorder {
    async fn put_object(
        &self,
        req: S3Request<PutObjectInput>,
    ) -> S3Result<S3Response<PutObjectOutput>> {
        self.record(Op::Put, &req.input.key)?;
        self.fs.put_object(req).await
    }

    async fn create_multipart_upload(
        &self,
        req: S3Request<CreateMultipartUploadInput>,
    ) -> S3Result<S3Response<CreateMultipartUploadOutput>> {
        self.record(Op::CreateMultipart, &req.input.key)?;
        self.fs.create_multipart_upload(req).await
    }

    async fn upload_part(
        &self,
        req: S3Request<UploadPartInput>,
    ) -> S3Result<S3Response<UploadPartOutput>> {
        self.record(Op::UploadPart, &req.input.key)?;
        self.fs.upload_part(req).await
    }

    async fn complete_multipart_upload(
        &self,
        req: S3Request<CompleteMultipartUploadInput>,
    ) -> S3Result<S3Response<CompleteMultipartUploadOutput>> {
        self.record(Op::CompleteMultipart, &req.input.key)?;
        self.fs.complete_multipart_upload(req).await
    }

    async fn abort_multipart_upload(
        &self,
        req: S3Request<AbortMultipartUploadInput>,
    ) -> S3Result<S3Response<AbortMultipartUploadOutput>> {
        self.record(Op::AbortMultipart, &req.input.key)?;
        self.fs.abort_multipart_upload(req).await
    }

    async fn get_object(
        &self,
        req: S3Request<GetObjectInput>,
    ) -> S3Result<S3Response<GetObjectOutput>> {
        self.record(Op::Get, &req.input.key)?;
        self.fs.get_object(req).await
    }

    async fn head_object(
        &self,
        req: S3Request<HeadObjectInput>,
    ) -> S3Result<S3Response<HeadObjectOutput>> {
        self.record(Op::Head, &req.input.key)?;
        self.fs.head_object(req).await
    }

    async fn list_objects(
        &self,
        req: S3Request<ListObjectsInput>,
    ) -> S3Result<S3Response<ListObjectsOutput>> {
        self.record(Op::List, req.input.prefix.as_deref().unwrap_or(""))?;
        self.fs.list_objects(req).await
    }

    async fn list_objects_v2(
        &self,
        req: S3Request<ListObjectsV2Input>,
    ) -> S3Result<S3Response<ListObjectsV2Output>> {
        self.record(Op::List, req.input.prefix.as_deref().unwrap_or(""))?;
        self.fs.list_objects_v2(req).await
    }

    async fn delete_object(
        &self,
        req: S3Request<DeleteObjectInput>,
    ) -> S3Result<S3Response<DeleteObjectOutput>> {
        self.record(Op::Delete, &req.input.key)?;
        self.fs.delete_object(req).await
    }

    async fn delete_objects(
        &self,
        req: S3Request<DeleteObjectsInput>,
    ) -> S3Result<S3Response<DeleteObjectsOutput>> {
        for object in &req.input.delete.objects {
            self.record(Op::Delete, &object.key)?;
        }
        self.fs.delete_objects(req).await
    }
}

/// An S3 bucket on a loopback port, served from a temporary directory.
pub struct MockBucket {
    pub runtime: tokio::runtime::Runtime,
    pub bucket: Bucket,
    pub client: Arc<dyn ObjectStore>,
    log: Log,
    accept: Arc<Mutex<Option<usize>>>,
    refuse_deletes: Arc<Mutex<bool>>,
    _root: TempDir,
}

impl Default for MockBucket {
    fn default() -> Self {
        Self::new()
    }
}

impl MockBucket {
    pub fn new() -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join(NAME)).unwrap();
        let (log, accept, refuse_deletes) = (Log::default(), Arc::default(), Arc::default());
        let recorder = Recorder {
            fs: s3s_fs::FileSystem::new(root.path()).unwrap(),
            log: Arc::clone(&log),
            accept: Arc::clone(&accept),
            refuse_deletes: Arc::clone(&refuse_deletes),
        };
        let (access_key_id, secret_access_key) = ("test-key", "test-secret");
        let mut builder = s3s::service::S3ServiceBuilder::new(recorder);
        builder.set_auth(s3s::auth::SimpleAuth::from_single(
            access_key_id,
            secret_access_key,
        ));
        let service = builder.build();

        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        runtime.spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                // Small responses would otherwise wait out the client's delayed ACK, about
                // 40 ms a request.
                socket.set_nodelay(true).unwrap();
                let service = service.clone();
                tokio::spawn(async move {
                    let _ = ConnBuilder::new(TokioExecutor::new())
                        .serve_connection(TokioIo::new(socket), service)
                        .await;
                });
            }
        });
        let bucket = Bucket {
            endpoint,
            name: NAME.to_owned(),
            access_key_id: access_key_id.to_owned(),
            secret_access_key: secret_access_key.to_owned(),
        };
        let client = bucket.client().unwrap();
        Self {
            runtime,
            bucket,
            client,
            log,
            accept,
            refuse_deletes,
            _root: root,
        }
    }

    /// Refuse every delete while `refuse`.
    pub fn refuse_deletes(&self, refuse: bool) {
        *self.refuse_deletes.lock().unwrap() = refuse;
    }

    /// The requests served since the last call, in order.
    pub fn take_requests(&self) -> Vec<(Op, String)> {
        std::mem::take(&mut self.log.lock().unwrap())
    }

    /// Accept `writes` more writes (PUTs and parts), then refuse them; `None` accepts all.
    pub fn accept_writes(&self, writes: Option<usize>) {
        *self.accept.lock().unwrap() = writes;
    }

    /// The size of every object under `prefix`, by key, in one listing, unrecorded.
    pub fn sizes(&self, prefix: &str) -> BTreeMap<String, u64> {
        let before = self.log.lock().unwrap().len();
        let listed: Vec<_> = self
            .runtime
            .block_on(self.client.list(Some(&Key::from(prefix))).try_collect())
            .unwrap();
        self.log.lock().unwrap().truncate(before);
        listed
            .into_iter()
            .map(|object| (object.location.to_string(), object.size))
            .collect()
    }

    /// Every object in the bucket. Its requests aren't recorded.
    pub fn objects(&self) -> BTreeMap<String, Vec<u8>> {
        let before = self.log.lock().unwrap().len();
        let objects = self.runtime.block_on(async {
            let listed: Vec<_> = self.client.list(None).try_collect().await.unwrap();
            let mut objects = BTreeMap::new();
            for object in listed {
                let bytes = self
                    .client
                    .get(&object.location)
                    .await
                    .unwrap()
                    .bytes()
                    .await
                    .unwrap();
                objects.insert(object.location.to_string(), bytes.to_vec());
            }
            objects
        });
        self.log.lock().unwrap().truncate(before);
        objects
    }

    /// Store `bytes` at `key`, unrecorded.
    pub fn put(&self, key: &str, bytes: Vec<u8>) {
        let before = self.log.lock().unwrap().len();
        self.runtime
            .block_on(self.client.put(&Key::from(key), PutPayload::from(bytes)))
            .unwrap();
        self.log.lock().unwrap().truncate(before);
    }

    /// The manifest of the destination at `prefix`, unrecorded.
    pub fn manifest(&self, prefix: &str) -> Option<PackedManifest> {
        let before = self.log.lock().unwrap().len();
        let manifest = self
            .runtime
            .block_on(Remote::new(&*self.client, prefix).manifest())
            .unwrap();
        self.log.lock().unwrap().truncate(before);
        manifest
    }

    /// The pages and trend files `manifest` names in the destination at `prefix`, as files
    /// ([`unpack`]), unrecorded.
    pub fn unpack(
        &self,
        prefix: &str,
        manifest: &PackedManifest,
    ) -> anyhow::Result<BTreeMap<String, Vec<u8>>> {
        let before = self.log.lock().unwrap().len();
        let files = self
            .runtime
            .block_on(unpack(&Remote::new(&*self.client, prefix), manifest));
        self.log.lock().unwrap().truncate(before);
        files
    }
}
