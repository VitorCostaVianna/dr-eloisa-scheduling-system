import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { schedulerImports } from './common/scheduler/scheduler-imports';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { TimeModule } from './common/time/time.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { NotificationsModule } from './notifications/notifications.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        // nunca logar corpo bruto de requests com senha/token — cada módulo que
        // expuser rota sensível deve redigir explicitamente esses campos.
        // set-cookie da resposta carrega os tokens de sessão (login e refresh).
        // IP do cliente é dado pessoal: sai do log o endereço/porta do socket e os
        // headers de proxy. O rate limit lê o request, não o log, e não é afetado.
        redact: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          'req.remoteAddress',
          'req.remotePort',
          'req.headers["x-forwarded-for"]',
          'req.headers["x-real-ip"]',
          'req.headers.forwarded',
        ],
      },
    }),
    // Dois throttlers para a rota que limita por minuto e por hora (ADR 034); o `hourly`
    // global é folgado para não afetar as demais (arquitetura §5).
    ThrottlerModule.forRoot([
      { name: 'default', ttl: 60_000, limit: 100 },
      { name: 'hourly', ttl: 3_600_000, limit: 10_000 },
    ]),
    // wildcard desligado (padrão): nomes de evento são literais (arquitetura §2.4).
    EventEmitterModule.forRoot(),
    // Lido ao carregar o módulo: o `dotenv/config` do main.ts já rodou.
    ...schedulerImports(process.env.SCHEDULER_ENABLED),
    TimeModule,
    PrismaModule,
    AuthModule,
    SchedulingModule,
    NotificationsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // ThrottlerModule.forRoot() só registra as opções — sem isto, nenhuma rota é
    // limitada de verdade. Módulos com rotas sensíveis (login, reset de senha) usam
    // @Throttle(...) por cima deste limite global pra apertar ainda mais.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
