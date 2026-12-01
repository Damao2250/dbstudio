# PostgreSQL + pldebugger，用于真实 pldbgapi 调试器集成测试。
# 官方 postgres 镜像的 PostgreSQL 是源码安装到 /usr/local；PGDG 的
# postgresql-16-pldebugger 包会把扩展装到 /usr/lib/postgresql/16 与
# /usr/share/postgresql/16，因此安装后需要复制到源码安装对应的目录。
FROM postgres:16-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
        > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-16-pldebugger \
    && mkdir -p /usr/local/lib/postgresql /usr/local/share/postgresql/extension \
    && cp /usr/lib/postgresql/16/lib/plugin_debugger.so /usr/local/lib/postgresql/ \
    && cp /usr/share/postgresql/16/extension/pldbgapi* /usr/local/share/postgresql/extension/ \
    && rm -rf /var/lib/apt/lists/*

COPY initdb/ /docker-entrypoint-initdb.d/
