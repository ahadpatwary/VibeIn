import { Injectable } from '@nestjs/common' 
import { UploadRepository } from '../interfaces/upload.interface';


@Injectable()
export class MongoUploadRepository implements UploadRepository  {
   constructor(){}

   
}