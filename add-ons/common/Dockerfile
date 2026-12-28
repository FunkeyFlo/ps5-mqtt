ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.24

# Node.js comes from the official image: Alpine's nodejs package trails Node's
# security releases. Keep its version equal to package.json's engines.node
# (ps5-mqtt/server/image checks the built image) and its Alpine release equal
# to BUILD_FROM's, because the node binary links against that release's musl,
# libstdc++ and libatomic.
FROM node:26.15.1-alpine3.24 AS node

FROM $BUILD_FROM

ENV LANG=C.UTF-8
ARG BUILD_VERSION

COPY --from=node /usr/local/bin/node /usr/local/bin/node

# The shared libraries the node binary needs. libatomic is for amd64 only: the
# arm64 binary does not link against it.
RUN apk add --no-cache libstdc++ libatomic

RUN mkdir -p ~/.config/playactor

RUN mkdir -p /app/ps5-mqtt

# The server's dependencies, installed from yarn.lock by `yarn package`. Do not
# run `npm install` here: npm does not read yarn.lock. ADD unpacks the tar and,
# without --chown, keeps the user id of whoever packaged it.
ADD --chown=0:0 ps5-mqtt/server/.packaged/node_modules.tar ./app/ps5-mqtt/server/

COPY ps5-mqtt/server/.packaged/app/ ./app/ps5-mqtt/
COPY run.sh ./app/ps5-mqtt/run.sh

# The server matches playactor's error text, so the CLI it shells out to has to
# be the copy it depends on, not whatever release is newest at build time.
# https://github.com/FunkeyFlo/ps5-mqtt/issues/719
ENV PATH="/app/ps5-mqtt/server/node_modules/.bin:${PATH}"

# set permissions for the Home Assistant add-on startup script
RUN chmod a+x /app/ps5-mqtt/run.sh

EXPOSE 8645

ENTRYPOINT ["/app/ps5-mqtt/run.sh"]
