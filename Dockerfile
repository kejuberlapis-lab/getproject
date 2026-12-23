FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js letter.js invoice.js ./
COPY public ./public
ENV PORT=3000
ENV DB_PATH=/data/data.db
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
