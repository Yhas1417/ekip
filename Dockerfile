FROM node:24-slim
WORKDIR /app
COPY server.js core.mjs package.json ./
COPY public ./public
RUN mkdir /data && chown node /data
ENV DATA_DIR=/data
VOLUME /data
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
