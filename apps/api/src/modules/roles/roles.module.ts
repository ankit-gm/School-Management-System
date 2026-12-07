import { Global, Module } from '@nestjs/common';
import { CaslAbilityFactory } from './casl-ability.factory';
import { RolesController } from './roles.controller';
import { RolesRepository } from './roles.repository';
import { RolesService } from './roles.service';

@Global()
@Module({
  controllers: [RolesController],
  providers: [CaslAbilityFactory, RolesRepository, RolesService],
  exports: [CaslAbilityFactory, RolesService],
})
export class RolesModule {}
