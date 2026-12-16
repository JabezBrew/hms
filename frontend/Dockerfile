# Frontend Dockerfile
# Multi-stage build: Node for build, Nginx for serving
#
# The final image is runtime-configurable. It defaults to Rust V2 mode while
# retaining legacy API build args for explicit older deploy flows.

# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Install dependencies first (better caching)
COPY package*.json ./
RUN npm ci --legacy-peer-deps

# Copy source and build
COPY . .

# Runtime-config build arguments. Rust V2 is the default mode.
ARG VITE_API_BASE_URL
ARG VITE_HMS_API_MODE
ARG VITE_V2_API_BASE_URL
ARG VITE_WS_URL
ARG VITE_DEFAULT_FACILITY_CODE
ARG VITE_MULTI_FACILITY_MODE
ARG VITE_RUM_ENABLED
ARG VITE_OPS_DASHBOARD_HOSTS
ARG HMS_BUILD_SHA

# Build the application
RUN npm run build

# Production stage
FROM nginx:alpine

ARG HMS_BUILD_SHA=unknown
LABEL org.opencontainers.image.revision="${HMS_BUILD_SHA}" \
      systems.thehms.component="frontend"

ARG VITE_API_BASE_URL
ARG VITE_HMS_API_MODE
ARG VITE_V2_API_BASE_URL
ARG VITE_WS_URL
ARG VITE_DEFAULT_FACILITY_CODE
ARG VITE_MULTI_FACILITY_MODE
ARG VITE_RUM_ENABLED
ARG VITE_OPS_DASHBOARD_HOSTS

ENV API_BASE_URL=${VITE_API_BASE_URL} \
    HMS_API_MODE=${VITE_HMS_API_MODE} \
    V2_API_BASE_URL=${VITE_V2_API_BASE_URL} \
    WS_URL=${VITE_WS_URL} \
    DEFAULT_FACILITY_CODE=${VITE_DEFAULT_FACILITY_CODE} \
    MULTI_FACILITY_MODE=${VITE_MULTI_FACILITY_MODE} \
    RUM_ENABLED=${VITE_RUM_ENABLED} \
    OPS_DASHBOARD_HOSTS=${VITE_OPS_DASHBOARD_HOSTS}

# Copy custom nginx configuration
COPY nginx.conf /etc/nginx/nginx.conf.template

# Copy built assets from builder
COPY --from=builder /app/dist /usr/share/nginx/html

# Retain pristine templates outside the web root across container restarts.
COPY --from=builder /app/dist/index.html /etc/nginx/index.html.template
COPY public/runtime-config.js /etc/nginx/runtime-config.js.template
COPY --chmod=755 start.sh /start.sh

# Expose port. Runtime can override with PORT, defaults to 80.
EXPOSE 80

# Start with our script
CMD ["/start.sh"]
