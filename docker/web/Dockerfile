FROM nginx:1.30.8-alpine3.24@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
RUN apk upgrade --no-cache
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY geostart-mockup-v6/ /usr/share/nginx/html/
COPY docker/web/basemap /usr/share/nginx/html/basemap
EXPOSE 80
