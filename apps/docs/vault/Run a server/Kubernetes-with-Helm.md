---
title: Kubernetes with Helm
order: 4
---

Install a Caelestis server into a Kubernetes cluster you already run. The chart runs the backend and frontend in one Pod behind a Service, and can add an Ingress. These steps don't create a cluster, a database or a bucket.

You need `kubectl` and [Helm](https://helm.sh/docs/intro/install/) connected to your cluster.

## 1. Download the chart

Open [GitHub releases](https://github.com/mia-cx/Caelestis/releases) and find the newest release titled **Caelestis server**. Under **Assets**, download the chart archive, the file named `caelestis-<version>.tgz`.

The archive pins the backend and frontend images of that release, so you don't set image versions yourself. Keep the file: you install from it, and [updates](Update-safely#helm) swap it for a newer one.

Save its path in a shell variable for the commands below, replacing the placeholder with the real file:

~~~sh
chart="$HOME/Downloads/caelestis-<version>.tgz"
~~~

## 2. Create the namespace and server Secret

Keep the Secrets and the Helm release in the same namespace. This creates the `caelestis` namespace and a Secret with two different private tokens:

~~~sh
kubectl create namespace caelestis
umask 077
printf 'ADMIN_TOKEN=%s\nCAELESTIS_READ_TOKEN=%s\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > server-secrets.env
kubectl -n caelestis create secret generic caelestis-server --from-env-file=server-secrets.env
~~~

`ADMIN_TOKEN` is the token you paste into Caelestis on Wplace to manage the server. Store `server-secrets.env` somewhere safe and keep it out of Git. If you use an external secret manager, create the same two keys there instead.

## 3. Choose storage

Write a values file, `my-values.yaml`, with one of these two setups.

### SQLite and a volume

The simplest setup keeps the database and artwork on one persistent volume and needs no other services:

~~~yaml
server:
  name: My group
  origin: https://caelestis.example.com
database:
  adapter: sqlite
storage:
  adapter: filesystem
persistence:
  enabled: true
  size: 10Gi
~~~

The volume must support POSIX file locks, so use local or block storage, not NFS or another network filesystem. Set `persistence.storageClass` to pick a storage class, or `persistence.existingClaim` to use a volume you already have. The volume stays when you uninstall the release.

### PostgreSQL and S3

For a PostgreSQL database, such as a [CloudNativePG](https://cloudnative-pg.io/) (CNPG) cluster, and an S3-compatible bucket, start from the [CNPG and S3 example](https://github.com/mia-cx/Caelestis/blob/main/deploy/helm/cnpg-s3.example.yaml):

~~~yaml
server:
  name: My group
  origin: https://caelestis.example.com
database:
  host: caelestis-db-rw.caelestis.svc
  existingSecret: caelestis-db-app
  tls:
    mode: verify-full
    existingSecret: caelestis-db-ca
storage:
  s3:
    bucket: caelestis
    endpoint: https://s3.example.com
    region: us-east-1
    forcePathStyle: true
    existingSecret: caelestis-s3
~~~

PostgreSQL and S3 are the chart's defaults, so this file sets only where they are. `database.host` is the writable primary: for CNPG, the cluster's `-rw` Service. Create the Secrets it names in the `caelestis` namespace:

| Secret named by | Keys |
| --- | --- |
| `database.existingSecret` | `username`, `password`, `dbname`. CNPG's `<cluster>-app` Secret already has them. |
| `database.tls.existingSecret` | `ca.crt`. CNPG's `<cluster>-ca` Secret already has it. |
| `storage.s3.existingSecret` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optionally `AWS_SESSION_TOKEN` |

The database user must be able to create and migrate tables. Use the application owner, not the PostgreSQL superuser. Keep the Caelestis bucket separate from the bucket CNPG stores its own backups in.

You can also mix the two, for example PostgreSQL with `storage.adapter: filesystem` and `persistence.enabled: true`.

## 4. Choose how people reach it

`server.origin` is the public HTTPS address painters will use. Then pick one:

- **The chart's Ingress.** Add this to `my-values.yaml`, with your ingress class and an existing TLS Secret:

  ~~~yaml
  ingress:
    enabled: true
    className: nginx
    host: caelestis.example.com
    tls:
      - secretName: caelestis-tls
        hosts: [caelestis.example.com]
  ~~~

  Your ingress controller must forward WebSocket upgrades and allow long-lived connections. Restrict access there if the dashboard should be private.
- **Traefik IngressRoute.** Leave the Ingress off and apply the [IngressRoute example](https://github.com/mia-cx/Caelestis/blob/main/deploy/helm/traefik-ingressroute.example.yaml) in the same namespace. Its service name must be `<release name>-caelestis`, which is `caelestis-caelestis` for the release name in step 5.
- **No public address yet.** Leave the Ingress off and test with port forwarding in step 6.

To let [linked accounts](Moderate-painters#find-linked-accounts) compare painters' networks, also set `server.clientIpHeader: x-forwarded-for` behind Traefik or nginx.

## 5. Install

~~~sh
helm lint "$chart" -f my-values.yaml
helm upgrade --install caelestis "$chart" \
  --namespace caelestis -f my-values.yaml --wait --timeout 10m
kubectl -n caelestis get pods,services
~~~

The Pod should show `2/2` containers ready.

## 6. Open the dashboard

Open your public address. Without one, forward the Service and open `http://localhost:3000` while the command runs:

~~~sh
kubectl -n caelestis port-forward service/caelestis-caelestis 3000:80
~~~

A new server shows **No templates yet**.

<!-- capture: The dashboard of a brand-new server showing No templates yet and the current header with Install Caelestis. Desktop width, cropped to the header and the empty state. Same capture as Run with Docker step 4. -->

Next, [set up your server for a group](Set-up-your-server-for-a-group).

## Operation

Keep `replicaCount: 1`. The chart replaces the Pod with `Recreate` updates, so the old backend releases the database before the new one starts.

To update, follow [Update safely](Update-safely#helm). A Helm rollback does not undo database migrations.

To collect per-Pod capacity metrics with the Prometheus Operator, set `metrics.podMonitor.enabled: true`. The monitor scrapes `/metrics` on the backend port. The [capacity metrics reference](https://github.com/mia-cx/Caelestis/blob/main/docs/capacity-metrics.md) explains each series.

### Use other images

To run images from GHCR or your own build, set `image` and `frontend.image` in `my-values.yaml`. For a digest reference such as `ghcr.io/mia-cx/caelestis-backend@sha256:…`, put the part before `@` in `repository` and the rest in `digest`:

~~~yaml
image:
  repository: ghcr.io/mia-cx/caelestis-backend
  digest: sha256:REPLACE_WITH_BACKEND_DIGEST
frontend:
  image:
    repository: ghcr.io/mia-cx/caelestis-frontend
    digest: sha256:REPLACE_WITH_FRONTEND_DIGEST
~~~

Take both digests from the same release's `backend-ghcr-image.txt` and `frontend-ghcr-image.txt`. For your own build, push both images to a registry the cluster can reach.
