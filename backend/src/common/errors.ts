import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';

/** Domain errors carry a stable code the app can switch on. */
export const bad = (code: string, message: string, extra?: object) => new BadRequestException({ code, message, ...extra });
export const conflict = (code: string, message: string, extra?: object) => new ConflictException({ code, message, ...extra });
export const notFound = (what: string) => new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const forbidden = (message = 'Not allowed', code = 'forbidden') => new ForbiddenException({ code, message });
export const tooMany = (code: string, message: string) => new HttpException({ code, message }, HttpStatus.TOO_MANY_REQUESTS);
export const unavailable = (code: string, message: string) => new HttpException({ code, message }, HttpStatus.SERVICE_UNAVAILABLE);
