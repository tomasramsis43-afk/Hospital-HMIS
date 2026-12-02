FROM node:22-alpine

WORKDIR /app/backend

COPY backend/package.json ./
RUN npm install

COPY backend/ ./
RUN npm run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0

EXPOSE 8080

# Run ordered, idempotent schema migrations before accepting traffic.
# Keep one API instance until migration locking and concurrency tests are complete.
CMD ["sh", "-c", "npm run migrate && npm start"]
