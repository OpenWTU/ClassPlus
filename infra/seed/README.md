# 演示数据

本地开发用的一次性种子，**只建演示数据，不涉及任何真实用户**。

| 文件 | 作用 |
|---|---|
| `demo-class.sql` | 建演示年级/班级（`DEMOG` / `DEMO01`）与管理员 `demo_admin`（口令 `123456`，仅本地演示） |

## 用法

```bash
# 确保 apps/api/.env 指向本地数据库并导出 DATABASE_URL
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f infra/seed/demo-class.sql

# 可选：再灌入演示活动（packages/db/prisma/seed.ts）
pnpm db:seed
```

> 演示口令仅用于本地体验，公开部署前请务必修改；生产环境不要执行本文件。
