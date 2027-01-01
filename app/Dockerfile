FROM node:24-alpine
WORKDIR /app

COPY package*.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci

COPY . .
RUN npm run build -w @jobsearch/client

RUN mkdir -p /app/data

EXPOSE 44455

ENV NODE_ENV=production
ENV DATABASE_PATH=/app/data/jobsearch.db

CMD ["sh", "-c", "npm run db:migrate && exec node --import tsx packages/server/src/index.ts"]
