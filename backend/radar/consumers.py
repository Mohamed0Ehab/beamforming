import asyncio
import json
from channels.generic.websocket import AsyncWebsocketConsumer
from .engine import RadarEngine


class RadarConsumer(AsyncWebsocketConsumer):
    """
    WebSocket consumer that runs the radar simulation loop.
    Each connected client gets its own engine instance.
    Sends state frames at ~20 fps.
    """

    async def connect(self):
        await self.accept()
        self.engine = RadarEngine()
        self.running = True
        self.loop_task = asyncio.ensure_future(self.simulation_loop())

    async def disconnect(self, close_code):
        self.running = False
        if hasattr(self, 'loop_task'):
            self.loop_task.cancel()

    async def receive(self, text_data):
        """Handle commands from the frontend."""
        try:
            msg = json.loads(text_data)
        except json.JSONDecodeError:
            return

        cmd = msg.get('cmd')

        if cmd == 'setMode':
            self.engine.set_mode(msg['mode'])

        elif cmd == 'setParam':
            self.engine.set_param(msg['key'], msg['value'])

        elif cmd == 'addBody':
            x = msg.get('x')
            y = msg.get('y')
            size = msg.get('size')
            self.engine.add_body(x, y, size)

        elif cmd == 'deleteBody':
            self.engine.delete_body(msg['bodyId'])

        elif cmd == 'moveBody':
            self.engine.move_body(msg['bodyId'], msg['x'], msg['y'])

        elif cmd == 'resizeBody':
            self.engine.resize_body(msg['bodyId'], msg['size'])

    async def simulation_loop(self):
        """Tick the engine and send state ~20 times per second."""
        try:
            while self.running:
                self.engine.tick()
                state = self.engine.get_state()
                await self.send(text_data=json.dumps(state))
                await asyncio.sleep(0.05)  # 20 fps
        except asyncio.CancelledError:
            pass