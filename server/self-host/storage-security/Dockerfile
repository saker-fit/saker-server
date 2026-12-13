FROM supabase/storage-api:v1.74.0@sha256:f1546fac6d1c7e345428ac904bfaa7be7cecd50a1f549fe1cf38c628a7b15c85
COPY . /opt/saker-storage-security/
RUN --network=none node /opt/saker-storage-security/apply.cjs
LABEL fit.saker.storage.security="busboy-3.1.1-sh03-backport-1"
