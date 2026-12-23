FROM node:20-alpine

WORKDIR /app

# Install production dependencies first so this layer is cached
# unless the dependency list changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY db ./db

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "src/server.js"]
