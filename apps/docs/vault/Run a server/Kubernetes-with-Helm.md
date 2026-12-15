---
title: Kubernetes with Helm
order: 4
---

<!-- story: As a self-hoster, I want to deploy the Caelestis server on Kubernetes with Helm, so that it runs in the cluster I already operate. -->
<!-- findings: F-KH1, F-KH2, N77, N78, A64, A65 -->

Deploy the backend and frontend in one Pod. The chart creates a Service and can also create an Ingress. Supply a PostgreSQL database, such as a CNPG cluster, and an S3-compatible bucket, or [keep everything on one volume](#use-sqlite-and-a-volume-instead) with SQLite and filesystem storage.

## Get the chart

You need an existing Kubernetes cluster, kubectl, and Helm. These commands do not create a cluster.

~~~sh
git clone https://github.com/mia-cx/Caelestis.git
cd Caelestis
kubectl create namespace caelestis
~~~

Skip namespace creation if it already exists. Keep Secrets and the Helm release in the same namespace.

## Start from the example

Copy the [CNPG and S3 example](https://github.com/mia-cx/Caelestis/blob/main/deploy/helm/cnpg-s3.example.yaml) to `my-values.yaml`. Replace its example hostnames, bucket, Secret names, and public origin.

~~~sh
cp deploy/helm/cnpg-s3.example.yaml my-values.yaml
~~~

For CNPG, use the writable-primary service. Any other PostgreSQL works the same way: point `database.host` at its writable primary.

The example turns on an nginx Ingress with TLS for `caelestis.example.com`. Set your own host and TLS Secret before you install it. To test with port forwarding first, without a public Ingress, set `ingress.enabled: false`.

### Use SQLite and a volume instead

For a single-volume server, start from these values instead of the example. The chart then stores the database and artwork on a persistent volume, and needs no database or S3 Secrets. The volume must support POSIX locks, such as local or block storage, not a network filesystem.

~~~yaml
server:
  existingSecret: caelestis-server
  origin: https://caelestis.example.com
database:
  adapter: sqlite
storage:
  adapter: filesystem
persistence:
  enabled: true
  size: 10Gi
~~~

Set `persistence.storageClass`, or `persistence.existingClaim` for a volume you already have. Either adapter can also use the volume on its own, for example PostgreSQL with filesystem storage.

## Create the Secrets

Create the Secrets in the Caelestis namespace with your usual secret manager.

| Secret referenced by | Keys |
| --- | --- |
| `server.existingSecret` | `ADMIN_TOKEN`, `CAELESTIS_READ_TOKEN`, with different private values |
| `database.existingSecret` | `username`, `password`, `dbname`, unless you changed `database.secretKeys`; CNPG's `-app` Secret has these keys |
| `database.tls.existingSecret` | `ca.crt`, unless you changed `database.tls.caKey` |
| `storage.s3.existingSecret` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optionally `AWS_SESSION_TOKEN` |

The database user needs permission to create and migrate application tables.

Keep secret values out of the values file.

Create the server Secret from a private file.

~~~sh
umask 077
printf 'ADMIN_TOKEN=%s\nCAELESTIS_READ_TOKEN=%s\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > server-secrets.env
kubectl -n caelestis create secret generic caelestis-server --from-env-file=server-secrets.env
~~~

Store that file securely and exclude it from Git. It contains the administrator credential you need to connect Caelestis on Wplace.

## Configure the chart

| Value | Set it to |
| --- | --- |
| `server.name` | Your server's display name |
| `server.season` | The Wplace canvas season |
| `server.origin` | Public dashboard origin, such as `https://caelestis.example.com` |
| `database.host` | The writable PostgreSQL primary |
| `database.tls.mode` | `verify-full` for a remote database |
| `storage.s3` | Your bucket, endpoint, region, and credentials Secret |
| `ingress` | Your ingress class, hostname, and existing TLS Secret |
| `server.clientIpHeader` | `x-forwarded-for` behind Traefik or nginx, so [linked accounts](Moderate-painters#find-linked-accounts) can compare networks |

## Install from a checkout

Set `image` and `frontend.image` in your values file to a matching [release pair](Container-images). For a local build, publish both images to a registry your cluster can reach.

For a digest reference such as `miacx/caelestis-backend@sha256:...`, put the part before `@` in `repository` and the rest in `digest`.

~~~yaml
image:
  repository: miacx/caelestis-backend
  digest: sha256:REPLACE_WITH_BACKEND_DIGEST
frontend:
  image:
    repository: miacx/caelestis-frontend
    digest: sha256:REPLACE_WITH_FRONTEND_DIGEST
~~~

Replace both placeholders with values from the same release. For tagged images, set `tag` instead of `digest`.

Start the stack and inspect its status and logs.

~~~sh
helm lint deploy/helm/caelestis -f my-values.yaml
helm upgrade --install caelestis deploy/helm/caelestis \
  --namespace caelestis --create-namespace \
  -f my-values.yaml --wait --timeout 10m
kubectl -n caelestis get pods,services
~~~

With `ingress.enabled: false`, forward the Service to test it locally.

~~~sh
kubectl -n caelestis port-forward service/caelestis-caelestis 3000:80
~~~

Open `http://localhost:3000` while that command runs. For public access, set `ingress.enabled: true`, configure its host and TLS, and use that HTTPS URL.

Before adding artwork, the dashboard shows an empty library.

![A dashboard with no templates.](images/dashboard/empty-server.png)

## Operation

Keep `replicaCount: 1`. The chart uses `Recreate` updates so the old backend releases database ownership before its replacement starts.

An ingress must forward WebSocket upgrades and permit long-lived connections. Restrict access at the ingress for a private dashboard.

To collect per-pod capacity metrics with Prometheus Operator, set `metrics.podMonitor.enabled: true`. The monitor scrapes `/metrics` on the backend port. See the [capacity metrics reference](https://github.com/mia-cx/Caelestis/blob/main/docs/capacity-metrics.md).

For upgrades and rollback, follow [Deployment and upgrades](Update-safely). A Helm rollback does not reverse database migrations.
