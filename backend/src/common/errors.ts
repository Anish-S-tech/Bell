import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

/** Domain errors carry a stable code the app can switch on. */
export const bad = (code: string, message: string, extra?: object) => new BadRequestException({ code, message, ...extra });
export const conflict = (code: string, message: string, extra?: object) => new ConflictException({ code, message, ...extra });
export const notFound = (what: string) => new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const forbidden = (message = 'Not allowed', code = 'forbidden') => new ForbiddenException({ code, message });
