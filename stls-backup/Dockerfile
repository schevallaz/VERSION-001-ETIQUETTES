# Agent de sauvegarde du TMS STLS (Synology DS918+, Docker)
FROM node:20-alpine
ENV TZ=Europe/Paris NODE_ENV=production
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
# la clé du compte de service est montée en lecture seule, jamais copiée dans l'image
ENV GOOGLE_APPLICATION_CREDENTIALS=/secrets/compte-service.json BACKUP_ROOT=/backup STORAGE_BUCKET=gestion-depot-de9a4.firebasestorage.app
CMD ["node", "src/agent.js"]
