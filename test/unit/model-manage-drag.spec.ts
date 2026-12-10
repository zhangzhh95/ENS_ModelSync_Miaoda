import { useDragAutoScroll } from '../../client/src/pages/ModelSync/useDragAutoScroll';

const cleanups: Array<() => void> = [];
jest.mock('react', () => ({
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (effect: () => () => void) => { cleanups.push(effect()); },
}));

describe('continuous drag scrolling lifecycle', () => {
  const frames = new Map<number, FrameRequestCallback>();
  const listeners = new Map<string, EventListener>();
  let nextFrame = 0;
  const frame = () => {
    const current = Array.from(frames.values());
    frames.clear();
    current.forEach((callback) => callback(0));
  };

  beforeEach(() => {
    frames.clear(); listeners.clear(); nextFrame = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      innerHeight: 800,
      addEventListener: (name: string, listener: EventListener) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name),
    } });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true,
      value: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; } });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true,
      value: (id: number) => frames.delete(id) });
  });
  afterEach(() => {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  });

  it('continues scrolling without additional dragover events and stops after a drop', () => {
    const hook = useDragAutoScroll();
    const element = { scrollTop: 0, getBoundingClientRect: () => ({ left: 100, right: 800, top: 200, bottom: 800 }) };
    Object.assign(hook.ref, { current: element });
    hook.start(400, 799);
    frame(); frame();
    expect(element.scrollTop).toBe(48);
    listeners.get('drop')?.(new Event('drop'));
    frame();
    expect(element.scrollTop).toBe(48);
    expect(frames.size).toBe(0);
  });

  it('changes scroll direction as the dragged pointer moves and cancels on unmount', () => {
    const hook = useDragAutoScroll();
    const element = { scrollTop: 100, getBoundingClientRect: () => ({ left: 100, right: 800, top: 200, bottom: 900 }) };
    Object.assign(hook.ref, { current: element });
    hook.start(400, 799);
    frame();
    const pointer = Object.assign(new Event('dragover'), { clientX: 400, clientY: 201 });
    listeners.get('dragover')?.(pointer);
    frame();
    expect(element.scrollTop).toBe(100);
    cleanups.splice(0).forEach((cleanup) => cleanup());
    expect(frames.size).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
