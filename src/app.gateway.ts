import { WebSocketGateway, SubscribeMessage, MessageBody, ConnectedSocket, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';

const ROOM_ID = '8888'; // 固定房间号

@WebSocketGateway({
  cors: {
    origin: '*', // 允许油猴脚本跨域连接
  },
})
export class AppGateway {
  @WebSocketServer()
  server: Server;

  // 1. 处理加入 (前端连上后会自动发 join)
  @SubscribeMessage('join')
  handleJoin(@ConnectedSocket() client: Socket) {
    // 不管前端传什么，强制加入 8888 号房
    client.join(ROOM_ID);
    console.log(`用户 ${client.id} 加入房间 ${ROOM_ID}`);
    return { event: 'joined', msg: '已连接' };
  }

  // 2. 处理同步动作
  // 把 data 类型改为 any，直接透传前端发来的 JSON
  @SubscribeMessage('action')
  handleAction(@MessageBody() data: any, @ConnectedSocket() client: Socket) {
    // data 长这样: { type: 'pause', currentTime: 120, rate: 1 }
    console.log(`收到动作: ${data.type} (时间: ${data.currentTime})`);

    // 广播给房间里的另一半 (不包括自己)
    client.to(ROOM_ID).emit('sync-video', data);
  }
}