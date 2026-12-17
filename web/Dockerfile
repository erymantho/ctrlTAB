FROM nginx:alpine

# Remove default config
RUN rm /etc/nginx/conf.d/default.conf

# Copy custom nginx config as a template; the entrypoint fills in the DNS resolver at start
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Copy frontend files
COPY html/ /usr/share/nginx/html/

EXPOSE 80