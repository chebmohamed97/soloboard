FROM golang:1.26.12-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY gen ./gen
COPY internal ./internal
COPY migrations ./migrations
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/soloboard .

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /
COPY --from=build /out/soloboard /soloboard
EXPOSE 50051 50052
USER nonroot:nonroot
HEALTHCHECK --interval=3s --timeout=1s --start-period=5s --retries=10 CMD ["/soloboard", "healthcheck"]
ENTRYPOINT ["/soloboard"]
