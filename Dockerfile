FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm run build:server

FROM node:22-alpine
RUN apk add --no-cache tzdata
ENV NODE_ENV=production CLIM_DONNEES=/donnees
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/outils ./outils
COPY package.json ./
USER node
EXPOSE 8787
CMD ["node", "dist-server/main.js"]
