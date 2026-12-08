import { Module } from '@nestjs/common';
import { FeesModule } from '../fees/fees.module';
import { LibraryController } from './library.controller';
import { LibraryRepository } from './library.repository';
import { LibraryService } from './library.service';

@Module({
  imports: [FeesModule],
  controllers: [LibraryController],
  providers: [LibraryRepository, LibraryService],
  exports: [LibraryService],
})
export class LibraryModule {}
