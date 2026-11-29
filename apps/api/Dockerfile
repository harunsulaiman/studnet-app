FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Prisma client types MUST be generated before tsc, otherwise the API compiles
# against a stale/empty @prisma/client and the image build fails or ships a
# broken client. Do not reorder these.
RUN npm run build:shared && npm run prisma:generate && npm run build:api

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/api ./apps/api
EXPOSE 8080
CMD ["node", "apps/api/dist/main.js"]