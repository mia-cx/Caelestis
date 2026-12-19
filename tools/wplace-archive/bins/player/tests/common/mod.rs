//! An HTTP server over a directory that can hold its answers, so what is in flight stays put
//! while a test looks. It answers Range requests, so it serves packed buckets too.

// Each test binary that includes it uses part of it.
#![allow(dead_code)]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub struct Server {
    pub url: String,
    /// Each held path asked for while holding, in arrival order.
    held: Arc<Mutex<Vec<String>>>,
    hold: Arc<(Mutex<bool>, Condvar)>,
    /// Each path asked for, in arrival order.
    asked: Arc<Mutex<Vec<String>>>,
}

impl Server {
    /// Serve `root`, holding the answer to each path `holds` names while
    /// [`holding`](Self::holding).
    pub fn new(root: PathBuf, holds: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self::with_ranges(root, move |path, _| holds(path))
    }

    /// Like `new`, with the inclusive byte range for packed requests.
    pub fn with_ranges(root: PathBuf, holds: impl Fn(&str, Option<(usize, usize)>) -> bool + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (held, asked) = (Arc::<Mutex<Vec<String>>>::default(), Arc::<Mutex<Vec<String>>>::default());
        let hold = Arc::new((Mutex::new(false), Condvar::new()));
        let (h, a, gate, holds) = (held.clone(), asked.clone(), hold.clone(), Arc::new(holds));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (root, held, asked, gate, holds) =
                    (root.clone(), h.clone(), a.clone(), gate.clone(), holds.clone());
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    let path = line.split(' ').nth(1).unwrap().trim_start_matches('/').to_owned();
                    let mut range = None;
                    while line != "\r\n" {
                        line.clear();
                        reader.read_line(&mut line).unwrap();
                        if let Some((header, bytes)) = line.split_once(':')
                            && header.eq_ignore_ascii_case("range")
                            && let Some(bytes) = bytes.trim().strip_prefix("bytes=")
                        {
                            let (start, end) = bytes.trim().split_once('-').unwrap();
                            range = Some((start.parse::<usize>().unwrap(), end.parse::<usize>().unwrap()));
                        }
                    }
                    asked.lock().unwrap().push(path.clone());
                    if holds(&path, range) {
                        let (lock, released) = &*gate;
                        let mut holding = lock.lock().unwrap();
                        if *holding {
                            held.lock().unwrap().push(path.clone());
                        }
                        while *holding {
                            holding = released.wait(holding).unwrap();
                        }
                    }
                    let response = match (fs::read(root.join(&path)), range) {
                        (Ok(body), None) => answer("200 OK", &body),
                        (Ok(body), Some((start, end))) => answer("206 Partial Content", &body[start..=end]),
                        (Err(_), _) => answer("404 Not Found", &[]),
                    };
                    let _ = stream.write_all(&response);
                });
            }
        });
        Self { url, held, hold, asked }
    }

    pub fn holding(&self, hold: bool) {
        let (lock, released) = &*self.hold;
        *lock.lock().unwrap() = hold;
        released.notify_all();
    }

    pub fn held(&self) -> Vec<String> {
        self.held.lock().unwrap().clone()
    }

    pub fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

fn answer(status: &str, body: &[u8]) -> Vec<u8> {
    let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
    [head.as_bytes(), body].concat()
}

pub fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < deadline, "never: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}
