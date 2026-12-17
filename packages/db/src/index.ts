import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';
export { Prisma } from '@prisma/client';

/**
 * 单例 PrismaClient。1 核 961MB 的机器上不允许出现第二个连接池。
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.PRISMA_LOG === '1' ? ['query', 'warn', 'error'] : ['warn', 'error'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export default prisma;
