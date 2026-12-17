-- 历史版本在「本地对象已清理、只剩云盘副本」时保留旧 wopanPath 引用
ALTER TABLE "file_version" ADD COLUMN IF NOT EXISTS "wopan_path" VARCHAR(512);
