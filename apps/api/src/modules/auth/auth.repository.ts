import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUserByEmailForAuth(email: string) {
    return this.prisma.user.findFirst({
      where: { email: email.toLowerCase(), deletedAt: null },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });
  }

  findUserById(userId: string) {
    return this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        userRoles: { include: { role: true } },
      },
    });
  }

  recordFailedLogin(userId: string, failedLoginCount: number, lockedUntil: Date | null) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount, lockedUntil },
    });
  }

  recordSuccessfulLogin(userId: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        failedLoginCount: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
    });
  }

  createSession(data: {
    id: string;
    userId: string;
    familyId: string;
    refreshTokenHash: string;
    ipAddress?: string;
    userAgent?: string;
    expiresAt: Date;
  }) {
    return this.prisma.userSession.create({ data });
  }

  findSessionByTokenHash(refreshTokenHash: string) {
    return this.prisma.userSession.findUnique({
      where: { refreshTokenHash },
      include: {
        user: {
          include: {
            userRoles: { include: { role: true } },
          },
        },
      },
    });
  }

  async rotateSession(
    oldSessionId: string,
    newSession: {
      id: string;
      userId: string;
      familyId: string;
      refreshTokenHash: string;
      ipAddress?: string;
      userAgent?: string;
      expiresAt: Date;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.userSession.create({ data: newSession });
      await tx.userSession.update({
        where: { id: oldSessionId },
        data: {
          revokedAt: new Date(),
          replacedById: newSession.id,
        },
      });
    });
  }

  async revokeFamily(familyId: string) {
    const sessions = await this.prisma.userSession.findMany({
      where: { familyId, revokedAt: null },
      select: { id: true },
    });
    await this.prisma.userSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return sessions.map((s) => s.id);
  }

  revokeSession(sessionId: string) {
    return this.prisma.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  enableMfa(userId: string, totpSecretEncrypted: string, mfaBackupCodesHash: string[]) {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: true,
        totpSecretEncrypted,
        mfaBackupCodesHash: mfaBackupCodesHash as Prisma.InputJsonValue,
      },
    });
  }

  updateBackupCodes(userId: string, mfaBackupCodesHash: string[]) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { mfaBackupCodesHash: mfaBackupCodesHash as Prisma.InputJsonValue },
    });
  }

  async consumeInviteAndSetPassword(tokenHash: string, passwordHash: string, email: string) {
    return this.prisma.$transaction(async (tx) => {
      const invite = await tx.userInviteToken.findUnique({
        where: { tokenHash },
        include: {
          user: {
            include: {
              userRoles: { include: { role: true } },
            },
          },
        },
      });
      if (
        !invite ||
        invite.usedAt ||
        invite.expiresAt <= new Date() ||
        invite.user.deletedAt ||
        invite.user.email.toLowerCase() !== email.trim().toLowerCase()
      ) {
        return null;
      }

      const claimed = await tx.userInviteToken.updateMany({
        where: { id: invite.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count === 0) return null;

      await tx.user.update({
        where: { id: invite.userId },
        data: {
          passwordHash,
          status: 'ACTIVE',
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });

      const mfaRequired = invite.user.userRoles.some((ur) => !ur.role.deletedAt && ur.role.mfaRequired);
      return {
        userId: invite.userId,
        email: invite.user.email,
        mfaRequired,
      };
    });
  }
}
