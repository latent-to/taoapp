FROM golang:1.25-alpine AS builder
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY static/ ./static/
COPY templates/ ./templates/
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-w -s" -o api-gate .

FROM alpine:latest AS certs
RUN --mount=type=cache,target=/var/cache/apk apk add ca-certificates && update-ca-certificates
RUN mkdir -p /app /app/static /app/templates && \
    chown -R 1000:1000 /app

FROM scratch
COPY --from=certs /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=certs --chown=1000:1000 /app /app
COPY --from=builder --chown=1000:1000 /build/api-gate /app/api-gate
COPY --from=builder --chown=1000:1000 /build/static/ /app/static/
COPY --from=builder --chown=1000:1000 /build/templates/ /app/templates/
WORKDIR /app
USER 1000
EXPOSE 8081 8082
ENTRYPOINT ["/app/api-gate"]
