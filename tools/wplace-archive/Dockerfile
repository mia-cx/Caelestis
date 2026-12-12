# The wplace-archive service image: every binary in this workspace but the desktop player
# (wplace-archive, wpa-encoder, wpa-merge, wpa-backfill, and the wpa-mock tile server for dry runs among
# them) in /usr/local/bin, run as a non-root user with its config at /config/archive.toml and its
# store at /data. Build it with scripts/build-image.sh.

FROM rust:1.97.0-slim-trixie AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked --workspace --bins --exclude wpa-player \
 && mkdir /out \
 && find target/release -maxdepth 1 -type f -executable -exec cp {} /out/ ';'

FROM debian:trixie-slim
# Uploads to R2 verify its certificate against the system's roots. iproute2 serves the pod
# egress sidecar (wpa-pod-egress, from scripts/pod-egress.sh).
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates iproute2 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /data --no-create-home archive \
 && mkdir /config /data \
 && chown archive /data
COPY --from=build /out/ /usr/local/bin/
COPY scripts/pod-egress.sh /usr/local/bin/wpa-pod-egress
USER 10001
WORKDIR /data
# The archiver saves its learned state when interrupted.
STOPSIGNAL SIGINT
ENTRYPOINT ["wplace-archive"]
CMD ["/config/archive.toml"]
