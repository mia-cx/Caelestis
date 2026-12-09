# The wplace-archive service image: every binary in this workspace but the desktop player
# (wplace-archive, wpa-merge, and the wpa-mock tile server for dry runs among them) in
# /usr/local/bin, run as a non-root user with its config at /config/archive.toml and its
# store at /data. Build it with scripts/build-image.sh.

FROM rust:1.97.0-slim-trixie AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked --workspace --bins --exclude wpa-player \
 && mkdir /out \
 && find target/release -maxdepth 1 -type f -executable -exec cp {} /out/ ';'

FROM debian:trixie-slim
# Uploads to R2 verify its certificate against the system's roots.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /data --no-create-home archive \
 && mkdir /config /data \
 && chown archive /data
COPY --from=build /out/ /usr/local/bin/
USER 10001
WORKDIR /data
ENTRYPOINT ["wplace-archive"]
CMD ["/config/archive.toml"]
