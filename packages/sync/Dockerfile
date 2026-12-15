FROM node:22-bookworm-slim
WORKDIR /app
COPY packages/sync/dist/server.js packages/sync/dist/cli.js ./
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 QUARK_DB=/data/quark.sqlite
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK CMD node -e "fetch('http://localhost:8787/health').then(r => process.exit(r.ok ? 0 : 1))"
ENTRYPOINT ["node","cli.js"]
