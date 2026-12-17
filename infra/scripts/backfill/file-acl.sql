CREATE TABLE IF NOT EXISTS file_acl (
  id          bigserial PRIMARY KEY,
  class_code  varchar(32)  NOT NULL,
  space       varchar(16)  NOT NULL,
  path        varchar(440) NOT NULL,
  mode        varchar(16)  NOT NULL,
  updated_by  varchar(32)  NOT NULL,
  -- 时间戳列存 UTC；DEFAULT 必须显式转，否则 now() 会按会话时区写入北京时间
  updated_at  timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CONSTRAINT file_acl_unique UNIQUE (class_code, space, path)
);
CREATE INDEX IF NOT EXISTS file_acl_lookup ON file_acl (class_code, space, path);
