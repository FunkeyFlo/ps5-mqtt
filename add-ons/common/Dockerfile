ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.21
FROM $BUILD_FROM

ENV LANG=C.UTF-8
ARG BUILD_VERSION

RUN apk add --no-cache --virtual .build-dependencies \
    make gcc g++ linux-headers udev git python3 && \
    apk add --no-cache "nodejs>=22.23.4" npm

RUN mkdir -p ~/.config/playactor

RUN mkdir -p /app/ps5-mqtt

COPY ps5-mqtt/server/.packaged/ ./app/ps5-mqtt/
COPY run.sh ./app/ps5-mqtt/run.sh

RUN cd /app/ps5-mqtt/server && \
    npm install --omit=dev --omit=optional

# The server matches playactor's error text, so the CLI it shells out to has to
# be the copy it depends on, not whatever release is newest at build time.
# https://github.com/FunkeyFlo/ps5-mqtt/issues/719
ENV PATH="/app/ps5-mqtt/server/node_modules/.bin:${PATH}"

# set permissions for the Home Assistant add-on startup script
RUN chmod a+x /app/ps5-mqtt/run.sh

EXPOSE 8645

ENTRYPOINT ["/app/ps5-mqtt/run.sh"]
