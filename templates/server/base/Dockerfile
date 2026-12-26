FROM oven/bun:1.4.5-slim AS packages
WORKDIR /app
COPY package.json bun.lock ./
COPY vendor vendor
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim
WORKDIR /app
ENV NODE_ENV=production DATABASE_URL=sqlite:///data/app.db
COPY --from=packages /app/node_modules node_modules
COPY . .
RUN mkdir /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=10s --start-period=30s CMD ["bun", "-e", "process.exit((await fetch('http://localhost:3000/health')).ok ? 0 : 1)"]
CMD ["bun", "src/main.ts"]
