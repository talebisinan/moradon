import { App, Channel } from "moradon";
import { z } from "zod";

const Message = z.object({ text: z.string() });
const rooms = new Channel<{ text: string }>("rooms");

export default new App().ws("/rooms/:room", { receive: Message }, (c) => {
  const room = c.req.param("room");
  return {
    open: (socket) => socket.join(rooms, room),
    message: (_, message) => rooms.publish(room, message),
  };
});
