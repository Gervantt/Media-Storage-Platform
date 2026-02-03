FROM node:18-alpine
WORKDIR /app
# sharp needs libc6-compat on alpine
RUN apk add --no-cache libc6-compat
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 3003
CMD ["node", "src/index.js"]
