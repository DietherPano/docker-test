FROM node:20-slim

# Install Python + C++
RUN apt update && apt install -y \
    python3 \
    g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server.js .

EXPOSE 3000
CMD ["node", "server.js"]
