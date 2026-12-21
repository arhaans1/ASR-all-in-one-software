# WhatsApp (QR) worker on whatsmeow. Build from the repository root:
#   docker build -f apps/wa-worker/Dockerfile -t asr-wa-worker .
# A static Go binary (pure-Go SQLite, no CGO) on a distroless image that runs as uid 65532 (nonroot).
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY apps/wa-worker/go.mod apps/wa-worker/go.sum ./
RUN go mod download
COPY apps/wa-worker/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/wa-worker .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/wa-worker /wa-worker
ENV PORT=8080 WA_DATA_DIR=/var/lib/asr-wa-worker
# whatsmeow's store (logins, Signal and LID keys): mount a host directory owned by 65532 here (docker-compose.yml).
VOLUME /var/lib/asr-wa-worker
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/wa-worker", "-healthcheck"]
ENTRYPOINT ["/wa-worker"]
