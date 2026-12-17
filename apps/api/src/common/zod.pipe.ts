import { BadRequestException, PipeTransform } from '@nestjs/common';
import type { ZodSchema } from 'zod';

/** 用 zod 校验并把错误整理成可读消息 */
export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      const details = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      throw new BadRequestException({
        code: 'validation_failed',
        message: details[0] ? `${details[0].path}: ${details[0].message}` : '参数校验失败',
        details,
      });
    }
    return r.data;
  }
}
