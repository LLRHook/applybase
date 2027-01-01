FROM node:24-alpine3.25 AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/

FROM manifests AS build
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/ packages/
RUN npm run build

# Only the server and shared code need runtime dependencies. npm retains the
# workspace links, so direct the runtime copy of shared at its compiled entry.
FROM manifests AS runtime
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --workspace=@jobsearch/server --workspace=@jobsearch/shared --no-audit --no-fund \
    && npm pkg set main=dist/index.js --workspace=@jobsearch/shared \
    && npm pkg set 'scripts.db:migrate=node packages/server/dist/db/migrate.js' 'scripts.transfer=node packages/server/dist/transfer.js' \
    && mkdir -p data && chown node:node data
COPY --from=build /app/packages/server/drizzle packages/server/drizzle/
COPY --from=build /app/packages/shared/dist packages/shared/dist/
COPY --from=build /app/packages/server/dist packages/server/dist/
COPY --from=build /app/packages/client/dist packages/client/dist/
COPY scripts/snapshot.mjs scripts/

ENV NODE_ENV=production DATABASE_PATH=/app/data/jobsearch.db
USER node
EXPOSE 44455
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 44455) + '/api/health', {signal: AbortSignal.timeout(2500)}).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "packages/server/dist/index.js", "--migrate"]
