import { Controller, Get, Inject } from '@nestjs/common';

import { AppService } from './app.service';

@Controller()
export class AppController {
   constructor(
      @Inject('aaa')
      private readonly appService: AppService
   ) {}

   @Get()
   getHello(): string {
      console.log("appservice");
      return this.appService.getHello();
   }
}
