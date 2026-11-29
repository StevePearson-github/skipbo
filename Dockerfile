# Skip-Bo online multiplayer server. Deploy this to any container host (Fly.io, Render, Railway, a VPS).
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json vite.server.config.ts ./
COPY src/shared src/shared
COPY src/server src/server
RUN npm run build:server

FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/out/server/index.js ./index.js
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "index.js"]
