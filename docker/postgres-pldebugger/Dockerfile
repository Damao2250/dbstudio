# PostgreSQL + pldebugger，用于真实 pldbgapi 调试器集成测试。
# 官方 postgres 镜像已配置 PGDG 源；如果某个平台没有该包，构建会直接失败，
# 不会静默生成一个“看起来能调试”的镜像。
FROM postgres:16-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-16-pldebugger \
    && rm -rf /var/lib/apt/lists/*

COPY initdb/ /docker-entrypoint-initdb.d/
