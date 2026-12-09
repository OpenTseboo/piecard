# Asterisk (Alpine package 20.x, PJSIP; Debian no longer ships it) for the compose profile `phone`. Config templates are rendered at start from the environment.
FROM alpine:3.22
RUN apk add --no-cache asterisk asterisk-curl asterisk-sample-config asterisk-srtp ca-certificates gettext \
 && mkdir -p /etc/asterisk/pjsip.d /tpl \
 # same uid/gid as the node user of web, so web can write 0600 account files that Asterisk can read
 && sed -i 's/^asterisk:x:[0-9]*:[0-9]*/asterisk:x:1000:1000/' /etc/passwd && sed -i 's/^asterisk:x:[0-9]*/asterisk:x:1000/' /etc/group \
 && chown -R 1000:1000 /etc/asterisk /var/lib/asterisk /var/log/asterisk /var/run/asterisk /var/spool/asterisk \
 && printf '[general]\nrtpstart=10000\nrtpend=10100\n' > /etc/asterisk/rtp.conf
COPY pjsip.conf extensions.conf manager.conf modules.conf /tpl/
# Secrets stay in the environment: a missing one stops the container instead of leaving the AMI open.
CMD ["sh", "-ec", "\
for v in AMI_PASSWORD LIVEKIT_SIP_PASSWORD SIP_HOOK_SECRET; do eval \"[ -n \\\"\\$$v\\\" ]\" || { echo \"$v is not set\" >&2; exit 1; }; done; \
envsubst '$AMI_PASSWORD $LIVEKIT_SIP_PASSWORD $EXTERNAL_IP' < /tpl/pjsip.conf > /etc/asterisk/pjsip.conf; \
envsubst '$AMI_PASSWORD' < /tpl/manager.conf > /etc/asterisk/manager.conf; \
cp /tpl/extensions.conf /tpl/modules.conf /etc/asterisk/; \
[ -z \"$EXTERNAL_IP\" ] || sed -i 's/^;EXT //' /etc/asterisk/pjsip.conf; \
chown 1000:1000 /etc/asterisk/pjsip.d; chmod 0700 /etc/asterisk/pjsip.d; chmod 0640 /etc/asterisk/pjsip.conf /etc/asterisk/manager.conf; chgrp asterisk /etc/asterisk/pjsip.conf /etc/asterisk/manager.conf; \
exec asterisk -f -U asterisk -G asterisk"]
