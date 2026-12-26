# The app as one executable that is compiled ahead of time, in an image without Bun and without its code.
FROM oven/bun:1.5.0-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY vendor vendor
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM debian:13-slim
WORKDIR /app
ENV NODE_ENV=production DATABASE_URL=sqlite:///data/app.db
COPY --from=build /app/dist/my-app ./
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=10s --start-period=30s CMD ["bash", "-c", "exec 3<>/dev/tcp/localhost/3000 && printf 'GET /health HTTP/1.0\\r\\n\\r\\n' >&3 && read -r _ status _ <&3 && [ \"$status\" = 200 ]"]
CMD ["./my-app"]
