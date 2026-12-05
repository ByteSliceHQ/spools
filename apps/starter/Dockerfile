# syntax=docker/dockerfile:1
# Production image: Bun runs the Spool's server (src/server.ts).
# Everything it remembers is in the services it is pointed at, so it needs no volume
# and any number of instances can run.

FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY . .
# What the server runs with, without the tools it is developed with.
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.4-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000
COPY --from=build /app ./
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "src/server.ts"]
