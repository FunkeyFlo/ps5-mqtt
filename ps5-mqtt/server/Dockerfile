# Standalone (non-Home-Assistant) image for ps5-mqtt.
#
# Unlike the Home Assistant add-on image (see add-ons/common/Dockerfile) this
# image is built on the official Node.js Alpine image and does not bundle the
# Home Assistant specific tooling (bashio, python3, git, build toolchain, ...).
#
# The build context is the server workspace (ps5-mqtt/server). The ready-to-ship
# application tree is produced by `yarn package` into `.packaged/` and is copied
# in as-is.
#
# Keep the Node.js version equal to package.json's engines.node (image/ checks
# the built image) and the Alpine release equal to the add-on's, so both images
# ship the same Node.js build.
FROM node:26.15.1-alpine3.24

ENV LANG=C.UTF-8

# tini runs as PID 1 so playactor processes orphaned by a shelljs timeout-kill
# are reaped instead of piling up as zombies until pid_max is exhausted.
# https://github.com/FunkeyFlo/ps5-mqtt/issues/420
RUN apk add --no-cache tini

RUN mkdir -p ~/.config/playactor

# The server's dependencies, installed from yarn.lock by `yarn package`. Do not
# run `npm install` here: npm does not read yarn.lock. ADD unpacks the tar and,
# without --chown, keeps the user id of whoever packaged it.
ADD --chown=0:0 .packaged/node_modules.tar /app/ps5-mqtt/server/

# Copy the packaged application tree (.packaged/app/... -> /app/ps5-mqtt/...).
COPY .packaged/app/ /app/ps5-mqtt/

# playactor is invoked as a CLI binary (via shell) by the redux sagas. It's
# already a dependency, so just put its local bin on PATH instead of
# installing it again globally.
ENV PATH="/app/ps5-mqtt/server/node_modules/.bin:${PATH}"

RUN chmod a+x /app/ps5-mqtt/run.sh

EXPOSE 8645

ENTRYPOINT ["/sbin/tini", "--", "/app/ps5-mqtt/run.sh"]
