# Robot Viewer: how the frontend works

A guide to the code in this folder, written for someone who knows ROS 2 but has never used JavaScript, TypeScript or
React. It starts from the big picture and gets more detailed as you go. Every example comes from this folder.

| Part | What you get from it |
|---|---|
| [1. The big picture](#1-the-big-picture) | Which file is the main one, who calls whom, how data gets here from ROS |
| [2. JavaScript and TypeScript for reading this code](#2-javascript-and-typescript-for-reading-this-code) | The syntax you need, explained with lines from these files |
| [3. React components](#3-react-components) | What a `.tsx` file is, and what "re-render" means |
| [4. Hooks](#4-hooks) | `useState`, `useRef`, `useEffect`, `useMemo` and custom hooks |
| [5. File-by-file tour](#5-file-by-file-tour) | What is inside each file, in detail |
| [6. Changing and debugging things](#6-changing-and-debugging-things) | Step-by-step recipes and how to see what is happening |
| [7. Glossary](#7-glossary) | Short definitions |

In VS Code, press `Ctrl+Shift+V` to read this file with its formatting. Links to code include line numbers, which can
drift as the code changes: if a link lands on the wrong line, search the file for the name mentioned next to it.

This file has no effect on the app. Only imported code gets bundled, and Next.js, Tailwind and TypeScript all ignore `.md` files.

---

## 1. The big picture

### 1.1 What the page does

The page at `http://localhost:50300/en/robot-viewer` shows the live robot in 3D, a table of joint values, and a panel
with the motion monitor's results. It is **read-only**: it watches the robot and never commands it.

The browser cannot talk to ROS directly, so a ROS node called `ft_web_bridge` translates between the two:

```text
   ROS 2 graph                           ft_web_bridge node                Browser
                                         (port 9091)

   /robot_description  ───────────────►  GET /robot_description ────────►  RobotViewer.tsx
   (mesh files on disk)  ─────────────►  GET /mesh?uri=...       ───────►  (builds the 3D model)

   /joint_states  ────────────────────►  ┐
   /motion_monitor/status  ───────────►  ├─ WebSocket /ws  ─────────────►  useRobotBridge.ts
   /motion_monitor/config  ───────────►  ┘                                 (receives everything live)
```

Two kinds of connection are used, because there are two kinds of data:

| | HTTP (`fetch`) | WebSocket |
|---|---|---|
| **Behaves like** | A ROS service call: ask once, get one reply | A ROS topic subscription: stays open, data keeps arriving |
| **Used for** | Big data that rarely changes: the URDF and the mesh files | Small data that changes all the time: joint values and monitor status |
| **Code** | [`RobotViewer.tsx`](RobotViewer.tsx#L181) | [`hooks/useRobotBridge.ts`](hooks/useRobotBridge.ts#L79) |

> **The browser connects to the bridge directly.** The Next.js server on port 50300 only delivers the page's code. After
> that, the code running in your browser opens its own connections to port 9091. So `localhost` in
> [`client/config.ts`](../../client/config.ts#L8) means *the computer running the browser*. To open the viewer from
> another PC, set `NEXT_PUBLIC_ROBOT_BRIDGE_URL` in `.env.local` to the robot PC's address and restart `npm run dev`.

### 1.2 The files

**The main file is [`RobotViewerPage.tsx`](RobotViewerPage.tsx).** It owns the page, and everything else plugs into it.

| File | Kind | Purpose |
|---|---|---|
| [`app/[locale]/(task)/robot-viewer/page.tsx`](<../../app/[locale]/(task)/robot-viewer/page.tsx>) | Route | Makes the URL exist. It only displays `RobotViewerPage`. |
| [`RobotViewerPage.tsx`](RobotViewerPage.tsx) | Component | **The main file.** Layout, badges, tabs and joint table. Connects the other pieces. |
| [`hooks/useRobotBridge.ts`](hooks/useRobotBridge.ts) | Custom hook | **The data source.** Holds the WebSocket and exposes what it receives. |
| [`RobotViewer.tsx`](RobotViewer.tsx) | Component | **The 3D view.** Creates the three.js scene, loads the robot, runs the render loop. |
| [`ellipsoidInset.ts`](ellipsoidInset.ts) | Plain class | Draws the position and orientation velocity ellipsoids in two small panels in the bottom-left corner of the 3D view. |
| [`monitorOverlay.ts`](monitorOverlay.ts) | Plain class | Draws monitor data in the 3D scene: translucent workspace box, one distance line per collision check, a dashed tool-to-box line, link tints, hulls. |
| [`MonitorPanel.tsx`](MonitorPanel.tsx) | Component | The "Monitor" tab: numbers, tables and the distance graph. |
| [`statusUi.tsx`](statusUi.tsx) | Small shared pieces | The `Badge` component and the colour styles. |
| [`client/types/robotBridge.ts`](../../client/types/robotBridge.ts) | Types only | The shape of every message the bridge sends. Like a set of `.msg` files. |
| [`client/config.ts`](../../client/config.ts#L8) | Settings | `ROBOT_BRIDGE_URL`, the bridge's address. |
| [`locales/en.json`](../../locales/en.json) (also `it`, `es`, `fr`, `de`) | Text | All text shown on screen, in each language, under the key `robotViewer`. |

### 1.3 Who calls whom

This is the tree of what is displayed inside what. The top levels are shared by the whole web app.

```text
app/layout.tsx                              <html> and <body>, theme
└─ app/[locale]/layout.tsx                  checks the language, loads its translations
   └─ components/LocaleLayoutClient.tsx     translation provider, navigation bar
      └─ app/[locale]/(task)/layout.tsx     adds nothing
         └─ robot-viewer/page.tsx           THE ROUTE
            └─ RobotViewerPage              THE MAIN FILE
               ├─ useRobotBridge()          opens the WebSocket, returns the live data
               ├─ Badge  (x4)               Bridge / Model / Joint data / Monitor
               ├─ RobotViewer               the 3D view
               │  └─ new MonitorOverlay()   not a component: a normal object living in the 3D scene
               └─ MonitorPanel              only while the "Monitor" tab is selected
                  ├─ LevelChip, Section, Stat, MarginBar
                  └─ MinDistanceTrace       the graph of the last 60 s
```

**How a URL finds its file.** In Next.js, folders inside `app/` become the URL and a `page.tsx` file marks a real page:

```text
app / [locale] / (task) / robot-viewer / page.tsx
       en                  robot-viewer                  ->  /en/robot-viewer
```

- `[locale]` in square brackets is a variable: it matches `en`, `it`, `es`, `fr` or `de`.
- `(task)` in round brackets is only for organizing folders, and it does not appear in the URL.

Nothing in the navigation menu links to this page yet, so you have to type the address.

### 1.4 What happens when you open the page

The bridge sends a few messages as soon as a browser connects ([`initial_messages()`](../../../theia_ros2_ws/src/ft_workcell_robotics/ft_web_bridge/src/ft_web_bridge_node.cpp#L511)),
so the page does not have to wait for anything to change:

```text
 1. The browser loads the page code. RobotViewerPage runs for the first time.
      status = 'connecting', descriptionRev = 0, no joint data yet.

 2. React puts the page on screen, then runs the setup code (the "effects"):
      RobotViewer creates the empty 3D scene and starts its render loop.
      useRobotBridge opens the WebSocket to ws://localhost:9091/ws.

 3. The connection opens.          -> status = 'connected'         -> Bridge badge turns green

 4. The bridge sends its first messages:
      {"type":"hello","protocol":1,"descriptionRev":1,"rateHz":30.0}
      {"type":"joints","t":12.345,"names":["shoulder_pan_joint", ...],"positions":[0.00000, ...]}
      {"type":"monitor_config", ...}   only if the monitor has published its config
      {"type":"monitor", ...}          only if the monitor is running

 5. "hello" sets descriptionRev to 1. The value goes down to RobotViewer as a prop, which starts the model loading:
      GET /robot_description  -> the URDF text
      GET /mesh?uri=...       -> one request per mesh
    When all meshes have been handled -> model = 'ready'           -> Model badge turns green

 6. From now on: "joints" at up to 30 Hz, "monitor" at up to 20 Hz. The robot moves on screen.
```

### 1.5 The life of one joint message

This is the most important flow in the viewer:

```text
 /joint_states topic (up to 500 Hz on the real robot)
        │
        ▼
 ft_web_bridge: the callback stores the newest values, a timer sends them at up to 30 Hz, as JSON
        │  (only if a joint moved, plus a 1 Hz keep-alive)
        ▼
 useRobotBridge.ts, ws.onmessage:
        jointsRef.current = { seq: ++seq, t, names, positions }
        │
        │   This only overwrites a variable. Nothing on screen changes yet. Two readers collect it:
        │
        ├───────────────────────────────────┐
        ▼                                   ▼
 FAST READER (about 60 times/s)      SLOW READER (5 times/s)
 RobotViewer.tsx render loop         useRobotBridge.ts uiTimer
 - new seq? then setJointValue()     - setJointTable(sample)
 - draw the 3D scene                 - React redraws the page
                                     - the joint table shows new numbers
```

### 1.6 The key design idea: two speeds

Almost every design choice in this folder follows from one fact: **React is not meant to recompute a whole page dozens of
times per second, while a 3D render loop is built to do exactly that.** So the code is split into two worlds.

| | React world | three.js world |
|---|---|---|
| **Draws** | Normal page content: text, badges, tables | The robot, in a `<canvas>` |
| **Updates** | About 5 times per second | Once per screen refresh, about 60 times per second |
| **Data comes from** | State (`useState`) | Refs (`useRef`), read directly in the loop |
| **Files** | `RobotViewerPage`, `MonitorPanel`, `statusUi` | The render loop in `RobotViewer`, `monitorOverlay` |

Keep this table in mind while reading. When you wonder "why isn't this in `useState`?", the answer is nearly always this
split. Part 4 explains the terms.

---

## 2. JavaScript and TypeScript for reading this code

### 2.1 Four things that are different from C++ and Python

**TypeScript is JavaScript plus type annotations, and the types are deleted before the code runs.** Browsers only
understand JavaScript. The types exist to catch mistakes while you develop. This has one important consequence:

```ts
msg = JSON.parse(event.data as string) as BridgeMessage;
```

`as BridgeMessage` is a promise you make to the compiler, not a check at runtime. If the C++ bridge sends a field with a
different name, nothing complains at this line: the value simply reads as `undefined` later. So you must keep
[`robotBridge.ts`](../../client/types/robotBridge.ts) and the JSON written by `ft_web_bridge_node.cpp` in agreement by
hand. A `.msg` file in ROS is enforced, and this one is not.

**File extensions.** `.ts` is TypeScript. `.tsx` is TypeScript that can also contain HTML-like tags (section 3.1).

**The browser runs your code on a single thread, driven by events.** Your code registers functions ("when a message
arrives, run this") and returns. Two functions never run at the same time, and each one runs to completion before the
next one starts. That is why the bridge's C++ node needs a mutex around its snapshot, but `jointsRef` needs none.

**Functions keep access to the variables around them ("closures").** This appears everywhere in this code:

```ts
useEffect(() => {
  let disposed = false;              // a local variable of this function...

  const connect = () => {
    if (disposed) return;            // ...still readable here, even much later
    // ...
  };

  return () => {
    disposed = true;                 // ...and this function changes that same variable
  };
}, [baseUrl]);
```

`connect` may run seconds later, long after the outer function has finished, and it still sees `disposed`. Each run of
the outer function gets its own separate `disposed`. Python closures work the same way.

### 2.2 Syntax cheat sheet

Every example below is from this folder.

| Syntax | Meaning | In Python |
|---|---|---|
| `const RECONNECT_DELAY_MS = 2000;` | A variable that cannot be reassigned | |
| `let disposed = false;` | A variable that can be reassigned | |
| `` `${bridgeUrl}/robot_description` `` | Text with values inserted. Note the backticks. | `f"{bridge_url}/robot_description"` |
| `const cm = (v) => fixed(v, 1, 100);` | A short function ("arrow function") | `cm = lambda v: fixed(v, 1, 100)` |
| `const connect = () => { ... };` | The same, with a multi-line body | `def connect(): ...` |
| `a === b`, `a !== b` | Equal, not equal. Always use three characters. | `a == b`, `a != b` |
| `connected ? 'ok' : 'error'` | If/else as a value. In C++ too. | `'ok' if connected else 'error'` |
| `const [tab, setTab] = useState(...)` | Takes an array apart into variables | `tab, set_tab = ...` |
| `const { status } = sample;` | Takes a field out of an object | `status = sample.status` |
| `const { clientWidth: w } = mount;` | Same, and renames it to `w` | `w = mount.clientWidth` |
| `{ ...prev, [key]: value }` | A copy of `prev` with one field changed | `{**prev, key: value}` |
| `bridge.monitorStatus?.level` | `.level`, or `undefined` if the object before `?.` is null/undefined | |
| `x ?? y` | `x`, unless `x` is null/undefined; then `y` | `y if x is None else x` |
| `table.names.map((name, i) => ...)` | Builds a new array from an array | `[... for i, name in enumerate(names)]` |
| `array.filter((x) => ...)` | Keeps the elements that pass the test | `[x for x in array if ...]` |
| `array.forEach((x) => ...)` | Runs a function for each element | `for x in array: ...` |
| `/\.stl$/i.test(uri)` | Regular expression: ends with `.stl`, any case | `re.search(r"\.stl$", uri, re.I)` |

**`null` and `undefined`** both mean "no value". `undefined` usually means "was never set", and `null` means "deliberately
empty". That is why you see tests like this one:

```ts
v === null || v === undefined ? '—' : v.toFixed(3)
```

**Bit flags** look the same as in C. Here the code keeps the causes whose bit is set in either mask
([`MonitorPanel.tsx:331`](MonitorPanel.tsx#L331)):

```ts
((status.warnCauses | status.criticalCauses) & MonitorCause[key]) !== 0
```

### 2.3 Importing and exporting

A file shares something with `export`, and another file receives it with `import`:

```ts
// statusUi.tsx
export type Tone = 'ok' | 'warn' | 'error' | 'idle';
export function Badge(...) { ... }

// RobotViewerPage.tsx
import { Badge, card, type Tone } from './statusUi';              // ./ = a file in this folder
import { ROBOT_BRIDGE_URL } from '@/client/config';               // @/ = the theia_frontend/ folder
import { useState } from 'react';                                 // no path = an installed package
```

`import type` or `type X` means "this is only a type", so it disappears when the code is built.

### 2.4 Types

A type describes what shape a value must have. The compiler checks this when you run `npm run typecheck`, and VS Code
shows errors while you type. These are all the forms used here:

```ts
// interface: the fields of an object. "?" marks a field as optional.
interface RobotViewerProps {
  bridgeUrl: string;
  live: boolean;
  onModelState?: (state: RobotModelState) => void;     // an optional function
}

// "|" means "one of these"
type MaybeNumber = number | null;
type Tone = 'ok' | 'warn' | 'error' | 'idle';          // exactly one of these four strings

// Record<K, V>: a dictionary with keys of type K and values of type V
const dotClass: Record<Tone, string> = { ok: 'bg-emerald-500', /* ... */ };

// <...> fills in a type parameter, like a C++ template
const [status, setStatus] = useState<BridgeConnectionStatus>('connecting');
```

**Tagged unions** are the most useful pattern. Several shapes share a `kind` or `type` field, and checking that field
tells the compiler which shape you have ([`RobotViewer.tsx:14`](RobotViewer.tsx#L14)):

```ts
export type RobotModelState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; meshErrors: number }
  | { kind: 'error'; message: string };

if (model.kind === 'error') {
  model.message;     // allowed: inside this "if" the compiler knows it is the 'error' shape
}
```

The WebSocket messages work the same way. `BridgeMessage` is a union, and `switch (msg.type)` selects the shape, so inside
`case 'joints':` the compiler knows that `msg.names` exists.

**Enum-like constants** ([`robotBridge.ts:32`](../../client/types/robotBridge.ts#L32)):

```ts
export const MonitorLevel = { unknown: 0, ok: 1, warn: 2, critical: 3 } as const;
export type MonitorLevelValue = (typeof MonitorLevel)[keyof typeof MonitorLevel];
```

The second line looks scary, but it only means "any value in that object", which gives `0 | 1 | 2 | 3`.

### 2.5 Promises: `.then` and `.catch`

Network requests take time, and the single thread must not wait for them. So `fetch` returns a **promise** immediately,
and you register what should happen when the result arrives ([`RobotViewer.tsx:181`](RobotViewer.tsx#L181), shortened):

```ts
fetch(`${bridgeUrl}/robot_description`, { cache: 'no-store' })
  .then(async (res) => {                       // the reply arrived
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).trim()}`);
    return res.text();                         // reading the body also takes time
  })
  .then((urdf) => {                            // the body arrived
    // build the robot
  })
  .catch((err) => {                            // anything above failed
    // report the error
  });
// This line runs BEFORE any of the code above.
```

`await` means "pause this `async` function until the result is ready, and let other code run meanwhile."

### 2.6 Classes

Classes work much as they do in C++. [`monitorOverlay.ts`](monitorOverlay.ts#L166) is the only one in this folder:

```ts
export class MonitorOverlay {
  private readonly group = new THREE.Group();          // member variable, created for each new object
  private config: BridgeMonitorConfigMessage | null = null;

  constructor(
    private readonly rosRoot: THREE.Group,             // shortcut: this also declares the member this.rosRoot
    private readonly bridgeUrl: string
  ) { /* ... */ }

  setConfig(config: BridgeMonitorConfigMessage | null) {
    this.config = config;                              // "this" is required to reach members
  }
}
```

---

## 3. React components

React is the library that keeps the page on screen in sync with your data. You describe what the page should look like
for the current data, and React works out which parts of the page have to change.

### 3.1 A component is a function that returns what to display

This one is from [`statusUi.tsx:22`](statusUi.tsx#L22), and it draws one coloured badge:

```tsx
export function Badge({ tone, label, value }: { tone: Tone; label: string; value: string }) {
  return (
    <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs ${toneClass[tone]}`}>
      <span className={`w-2 h-2 rounded-full ${dotClass[tone]}`} />
      <span className="font-medium">{label}:</span>
      <span>{value}</span>
    </div>
  );
}
```

The HTML-looking part is **JSX**, and it is why the file is `.tsx`. The rules are:

- Lowercase tags (`<div>`, `<span>`, `<table>`) are real HTML elements. Capitalized tags (`<Badge>`) are your components.
- Curly braces `{...}` insert a JavaScript value.
- It is `className`, not HTML's `class`.

### 3.2 Props are the inputs of a component

The parent passes values like function arguments ([`RobotViewerPage.tsx:89`](RobotViewerPage.tsx#L89)):

```tsx
<Badge tone={connectionTone} label={t('badges.bridge')} value={t(`connection.${bridge.status}`)} />
```

The only way to send data **down** is props. To send information **up**, the parent passes a function and the child calls
it. For example, the page gives `RobotViewer` a function ([`RobotViewerPage.tsx:119`](RobotViewerPage.tsx#L119)):

```tsx
<RobotViewer onModelState={setModel} ... />
```

and `RobotViewer` calls it when the model is loaded ([`RobotViewer.tsx:193`](RobotViewer.tsx#L193)):

```ts
onModelStateRef.current?.({ kind: 'ready', meshErrors });
```

That is how the Model badge, which belongs to the parent, knows what happened inside the child.

### 3.3 Conditions and lists inside JSX

There is no `if` inside JSX, so these three forms are used instead:

```tsx
// A && B : show B only if A is true (RobotViewerPage.tsx:99)
{bridge.protocolMismatch !== null && (
  <div>...</div>
)}

// A ? B : C : show B or C (RobotViewerPage.tsx:162, shortened)
{tab === 'monitor' ? (
  <MonitorPanel ... />
) : (
  <table>...</table>
)}

// .map : one row per joint (RobotViewerPage.tsx:179, shortened)
{table.names.map((name, i) => (
  <tr key={name}>
    <td>{name.replace(/_joint$/, '')}</td>
  </tr>
))}
```

The `key` gives each list item a stable identity, so React can tell which row is which between redraws. Every list needs
one.

A component can also return early, like any function. [`MonitorPanel`](MonitorPanel.tsx#L318) shows a help message when
there is no data:

```tsx
if (!live || !status) {
  return <div>...the command to start the monitor...</div>;
}
```

### 3.4 Styling: those long `className` strings

`flex items-center gap-2 px-3 rounded-full` is **Tailwind CSS**. Each word is one small style rule:

| Class | Meaning |
|---|---|
| `flex`, `grid` | Lay out the children in a row, or in a grid |
| `p-4`, `px-3`, `mb-2` | Padding and margin |
| `text-xs`, `font-medium` | Text size and weight |
| `dark:text-slate-300` | Applies only in dark mode |
| `lg:col-span-2` | Applies only on large screens |
| `absolute`, `relative`, `inset-0` | Exact positioning, used for the box over the 3D view |

You can ignore these strings while learning how the logic works.

### 3.5 Re-rendering: the idea everything else depends on

**Rendering means React calls your component function again.** The function runs from top to bottom and returns the new
JSX. React compares it with the previous result and changes only what is different on the page.

This has some surprising results:

- **The function runs many times** over the life of the page, not once. `RobotViewerPage` runs up to 5 times per second.
- **Normal local variables start fresh on every run.** So values derived from other data can simply be computed each
  time, as in [`RobotViewerPage.tsx:25`](RobotViewerPage.tsx#L25):

  ```ts
  const connected = bridge.status === 'connected';
  const live = connected && bridge.jointsLive;
  ```

- **You need a way to remember things between runs.** That is what hooks are for.
- **When a component re-renders, its children normally re-render too.** So `RobotViewer` also re-runs at up to 5 Hz. This
  does not destroy the 3D scene, because the scene is created inside an effect that only runs when its dependencies
  change (section 4.4).

A component re-renders when its own state changes, or when its parent re-renders.

### 3.6 `'use client'`

Next.js can run a component on the server or in the browser. A file that starts with `'use client'` runs in the browser,
and everything it imports does too. Anything using hooks, WebSockets or WebGL needs this.

- `page.tsx` has no `'use client'`, so it is a server component. It needs nothing from the browser.
- `RobotViewerPage.tsx` has it, so the whole viewer below it runs in the browser.
- `monitorOverlay.ts` and `statusUi.tsx` do not need it themselves, since only client files import them.

One detail: client components also run once on the server, to produce the first HTML. The server has no WebSocket or
GPU, but this causes no problem because effects (section 4.4) only ever run in the browser.

---

## 4. Hooks

A **hook** is a function that lets a component use a React feature, most importantly remembering data between re-renders.
Hook names always start with `use`.

### 4.1 The hooks in this folder

| Hook | Plain meaning | Where it is used |
|---|---|---|
| `useState` | Remember a value, and **redraw** the component when it changes | Connection status, selected tab, overlay toggles |
| `useRef` | Remember a value, and **do not redraw** when it changes | Joint data at full rate, the 3D scene objects |
| `useEffect` | Run setup code after rendering, and clean up later | WebSocket, 3D scene, loading the model |
| `useMemo` | Remember a computed result until its inputs change | The graph's calculations |
| `useTranslations` | Library hook (`next-intl`) returning the text lookup function `t` | Most components |
| `useLocale` | Library hook returning the current language, e.g. `'en'` | The "back" link |
| `useRobotBridge` | **Our own** hook, built from the ones above | `RobotViewerPage` |

For ROS people, here is a rough comparison:

| React | Closest thing in a ROS node |
|---|---|
| `useState` | A member variable where assigning a new value also refreshes the UI |
| `useRef` | A plain member variable |
| `useEffect` setup and cleanup | A constructor and destructor, or `on_activate` and `on_deactivate` |
| `ws.onmessage` | A subscription callback |
| `setInterval` | A wall timer |
| `requestAnimationFrame` | A timer synchronized to the screen refresh |

### 4.2 `useState`: remember and redraw

```ts
const [tab, setTab] = useState<'joints' | 'monitor'>('joints');
//     │     │                  │                      └ initial value, used on the first render only
//     │     │                  └ the type: only these two strings are allowed
//     │     └ the function that changes the value
//     └ the current value
```

Follow what happens when you click the "Monitor" tab ([`RobotViewerPage.tsx:158`](RobotViewerPage.tsx#L158)):

```tsx
<button className={tabClass(tab === 'monitor')} onClick={() => setTab('monitor')}>
```

1. The browser fires the click, and React calls `setTab('monitor')`.
2. React stores the new value and schedules a re-render.
3. React calls `RobotViewerPage()` again. This time `useState` returns `'monitor'`.
4. The JSX now contains `<MonitorPanel>` instead of the table, and the 3D view's column is narrower.
5. React updates only the parts of the page that changed. The 3D view stays where it is.

**Three rules:**

1. **Always use the setter.** A plain assignment like `tab = 'monitor'` would not redraw anything.
2. **The new value appears on the next render, not on the next line.** `setTab('monitor')` does not change `tab` during
   the current run.
3. **Replace objects, do not modify them.** React notices a change by checking whether it got a *different object*. So
   the overlay toggle buttons build a new one ([`RobotViewerPage.tsx:160`](RobotViewerPage.tsx#L160)):

   ```ts
   setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
   ```

**The function form.** `setSomething` also accepts a function, which receives the latest value. If the function returns the
same value, React skips the redraw. The bridge hook uses this to avoid redrawing when no new sample arrived
([`useRobotBridge.ts:127`](hooks/useRobotBridge.ts#L127)):

```ts
setJointTable((prev) => (prev?.seq === sample?.seq ? prev : sample));
```

The function form is not just a convenience here. This code runs inside a timer that was created during the first render,
so writing `jointTable` directly would read the value from that first render forever. This trap is called a **stale
closure**.

### 4.3 `useRef`: remember without redrawing

`useRef` gives you a small box, `{ current: value }`. React gives you the same box on every render, and changing what is
inside does not cause a redraw. It has two uses here.

**Use 1: fast data.** The bridge hook writes joint data into a ref, up to 30 times per second
([`useRobotBridge.ts:99`](hooks/useRobotBridge.ts#L99)):

```ts
jointsRef.current = { seq: ++seq, t: msg.t, names: msg.names, positions: msg.positions };
```

and the render loop reads it directly, about 60 times per second ([`RobotViewer.tsx:131`](RobotViewer.tsx#L131)):

```ts
const sample = jointsRef.current;
if (robot && sample && sample.seq !== appliedSeqRef.current) {
  // apply the joint values
}
```

The box itself never changes, so passing `jointsRef` as a prop does not trigger anything. The `seq` counter works like a
`header.seq`: the loop compares it to the last value it applied, and does the work only for a new sample.

If joints were stored in `useState` instead, the whole page would re-render 30 times per second just to move the robot,
and the render loop still could not see the new values because of the stale closure problem.

**Use 2: a handle on an element of the page.** `ref={...}` in JSX makes React put the real page element into the box
([`RobotViewer.tsx:68`](RobotViewer.tsx#L68) and [`:277`](RobotViewer.tsx#L277)):

```tsx
const mountRef = useRef<HTMLDivElement>(null);       // starts empty
// ...
<div ref={mountRef} ... />                           // after rendering, mountRef.current is that <div>
```

The 3D setup then attaches the canvas to that element ([`RobotViewer.tsx:90`](RobotViewer.tsx#L90)):

```ts
mount.appendChild(renderer.domElement);
```

**Which one should I use?**

| | Local variable | `useRef` | `useState` |
|---|---|---|---|
| Survives a re-render? | No | Yes | Yes |
| Changing it redraws the page? | No | No | Yes |
| Use it for | Values computed from other data | Fast data, objects like the 3D scene, page elements | Anything shown in the JSX |
| Example | `connected` | `jointsRef`, `sceneRef` | `tab`, `status` |

### 4.4 `useEffect`: setup and cleanup

A component function should only *compute what to display*. Anything that touches the outside world, such as opening a
socket, starting a timer or creating a 3D scene, goes in an **effect**. Effects run *after* the page has been updated.

```ts
useEffect(() => {
  // SETUP: runs after rendering

  return () => {
    // CLEANUP: runs before the next setup, and when the component leaves the page
  };
}, [a, b]);    // DEPENDENCIES: re-run only if a or b changed since the last render
```

The dependency array decides when it runs:

| Written as | Runs |
|---|---|
| `useEffect(fn)` | After every render (not used in this folder) |
| `useEffect(fn, [])` | Once, when the component appears |
| `useEffect(fn, [a, b])` | When it appears, and again whenever `a` or `b` changes |

Here is the complete pattern in its simplest form, from [`useRobotBridge.ts`](hooks/useRobotBridge.ts#L66) with the details
removed:

```ts
useEffect(() => {
  // SETUP
  let ws = null;
  let disposed = false;
  const connect = () => { /* create the WebSocket */ };
  const uiTimer = setInterval(() => { /* refresh the UI */ }, TABLE_UPDATE_MS);
  connect();

  // CLEANUP
  return () => {
    disposed = true;
    clearInterval(uiTimer);
    ws?.close();
  };
}, [baseUrl]);     // only changes if the bridge address changes
```

Without the cleanup, leaving the page would leave a socket and a timer running forever, and returning to the page would
add a second set.

**The four effects in `RobotViewer.tsx`:**

| Line | Depends on | What it does |
|---|---|---|
| [81](RobotViewer.tsx#L81) | `jointsRef, monitorRef, bridgeUrl` (never change in practice) | Creates the scene and starts the render loop. Cleanup frees everything. |
| [160](RobotViewer.tsx#L160) | `monitorConfig` | Passes the monitor's config to the overlay |
| [193](RobotViewer.tsx#L193) | `overlayOptions` | Passes the toggle values to the overlay |
| [169](RobotViewer.tsx#L169) | `bridgeUrl, descriptionRev` | Loads or reloads the robot model |

So when `RobotViewer` re-renders because of a new `jointTable` in the parent, its props have not changed, none of these
effects run, and the scene is left alone. And when a new URDF is published, only `descriptionRev` changes, so only the last
effect runs: the robot reloads without recreating the scene.

**Effects run in the order they are written.** That is why the last effect can rely on `sceneRef.current`, which the first
effect has set. Child effects also run before parent effects, so the scene exists before the WebSocket opens.

**Handling results that arrive too late.** The model takes time to download. If a new `descriptionRev` arrives meanwhile,
the old download must not overwrite the new robot. The `cancelled` flag handles this
([`RobotViewer.tsx:176`](RobotViewer.tsx#L176), shortened):

```ts
useEffect(() => {
  let cancelled = false;                   // each run of the effect has its own variable
  fetch(...).then((urdf) => {
    if (cancelled) return;                 // a newer run replaced this one: ignore the result
    // ...
  });
  return () => { cancelled = true; };      // runs when descriptionRev changes
}, [bridgeUrl, descriptionRev]);
```

**Why does everything seem to run twice during development?** `reactStrictMode: true` in `next.config.js` makes React run
setup, then cleanup, then setup again when a component first appears. It does this on purpose, only in development, to
reveal missing cleanup code. So you may see two WebSocket connections in the bridge log when the page opens, and the first
one closes right away. This is normal.

### 4.5 `useMemo`: skip repeated calculations

`useMemo` stores a calculated result and recalculates only when its dependencies change. The distance graph uses it
([`MonitorPanel.tsx:187`](MonitorPanel.tsx#L187), shortened):

```ts
const { points, path, yMax, now } = useMemo(() => {
  const history = historyRef.current;
  // convert the history into the points of the SVG line
  return { points: mapped, path: d, yMax: top, now: latest };
}, [tick, thresholds, plotHeight, plotWidth]);
```

Moving the mouse over the graph changes `hoverX`, which re-renders this component. The memo keeps the path from being
rebuilt on each mouse movement.

Notice the `tick` input. `historyRef` is a ref whose array is changed in place, so React cannot see when it has new data.
The parent therefore passes `tick={status.seq}`, a number that changes with each new status. The result is recalculated
because of `tick`, even though the code never reads it. The `eslint-disable` comment above the dependency list tells the
linter that this is intentional.

### 4.6 Custom hooks: `useRobotBridge`

A custom hook is **just a function whose name starts with `use` and that calls other hooks.** There is no other special
mechanism. It lets you move logic out of a component.

Here is its structure ([`useRobotBridge.ts:53`](hooks/useRobotBridge.ts#L53), shortened):

```ts
export function useRobotBridge(baseUrl: string): RobotBridgeState {
  const [status, setStatus] = useState<BridgeConnectionStatus>('connecting');
  const jointsRef = useRef<JointSample | null>(null);
  // ... more state and refs ...

  useEffect(() => {
    // open the socket, handle messages, start the timer
    return () => { /* close everything */ };
  }, [baseUrl]);

  return { status, jointsRef, /* ... */ };    // whatever the component should have access to
}
```

And here is how it is used ([`RobotViewerPage.tsx:20`](RobotViewerPage.tsx#L20)):

```ts
const bridge = useRobotBridge(ROBOT_BRIDGE_URL);
// bridge.status, bridge.jointsLive, bridge.jointsRef, ...
```

The state in the hook **belongs to the component that calls it**. When the hook calls `setStatus`, `RobotViewerPage`
re-renders. Separating it gives three benefits: the page has no networking code, `RobotViewer` can be reused on any page
that has the bridge data, and the data outlives the tabs. This last point matters: the 60 s graph history lives in the
hook, so it keeps growing while the Monitor tab is closed.

### 4.7 The two rules of hooks

1. **Only call hooks from components or from other hooks.**
2. **Always call the same hooks in the same order: never inside an `if`, a loop, or after an early `return`.**

Rule 2 exists because React identifies your hooks by *call order* ("the first `useState` of this component, the second..."),
since it has no other way to tell them apart.

You can see this rule shaping `MonitorPanel.tsx`. `MonitorPanel` returns early at [line 318](MonitorPanel.tsx#L318) when
there is no data, so it only has one hook, placed before that return. The graph needs more hooks, so it is a separate
component, `MinDistanceTrace`, and only appears once there is data. This has a second benefit: hovering over the graph
changes `hoverX`, which redraws only `MinDistanceTrace` instead of the whole panel.

---

## 5. File-by-file tour

Suggested reading order: `page.tsx`, then the first 26 lines of `RobotViewerPage.tsx`, then `useRobotBridge.ts`, and then
the rest of the files below.

### 5.1 [`page.tsx`](<../../app/[locale]/(task)/robot-viewer/page.tsx>): the route

```tsx
import { RobotViewerPage } from '@/components/robotViewer/RobotViewerPage';

export default function RobotViewer() {
  return <RobotViewerPage />;
}
```

This is the entire file. Next.js looks for the `export default` of a `page.tsx`. The logic stays in `components/`, and
`app/` only defines the URLs. (This function is also called `RobotViewer`, but it has nothing to do with the 3D component
with the same name.)

### 5.2 [`RobotViewerPage.tsx`](RobotViewerPage.tsx): the main file

It has two parts: the logic at the top turns data into what to display, and the JSX below it arranges that on the page.

**State** ([lines 18-23](RobotViewerPage.tsx#L18)):

```ts
const t = useTranslations('robotViewer');                       // text lookup
const locale = useLocale();                                     // 'en', 'it', ...
const bridge = useRobotBridge(ROBOT_BRIDGE_URL);                // ALL live data comes from here
const [model, setModel] = useState<RobotModelState>({ kind: 'idle' });     // reported by RobotViewer
const [tab, setTab] = useState<'joints' | 'monitor'>('joints');            // the selected tab
const [overlays, setOverlays] = useState<MonitorOverlayOptions>(DEFAULT_OVERLAYS);  // the toggle buttons
```

**Derived values** ([lines 25-69](RobotViewerPage.tsx#L25)) turn that state into colours and text for the badges:

```ts
const connectionTone: Tone = connected ? 'ok' : bridge.status === 'connecting' ? 'warn' : 'error';
```

Read a chain of `? :` like an `if / else if / else`.

**Text from `t`.** The code never contains on-screen text directly, so the page can switch language.
`t('model.ready')` looks up `robotViewer.model.ready` in `locales/en.json`, or in whichever language is active. Values can
be filled in:

```ts
t('model.readyWithErrors', { count: model.meshErrors })
// en.json: "readyWithErrors": "loaded, {count} meshes missing"
```

**Where each piece of bridge data goes:**

| From `useRobotBridge` | Speed | Goes to | Used for |
|---|---|---|---|
| `status` | On change | Page | Bridge badge, help box |
| `descriptionRev` | On change | `RobotViewer` | Triggers the model loading |
| `jointsLive` | 5 Hz check | Page | Joint badge; with `status`, the `live` prop that greys out the robot |
| `jointTable` | 5 Hz | Page | The joint table |
| `jointsRef` | Full rate | `RobotViewer` | Moves the robot in the render loop |
| `protocolMismatch` | On change | Page | Warning box |
| `monitorLive` | 5 Hz check | Page, `MonitorPanel` | Is the monitor running? |
| `monitorStatus` | 5 Hz | Page, `MonitorPanel` | Numbers and levels |
| `monitorConfig` | On change | `RobotViewer`, `MonitorPanel`, page | Thresholds, joint names, workspace box |
| `monitorRef` | Full rate | `RobotViewer`, then `MonitorOverlay` | Lines and colours in the 3D view |
| `monitorHistoryRef` | 5 Hz growth | `MonitorPanel`, then `MinDistanceTrace` | The 60 s graph |

**Notice the comment on [line 111](RobotViewerPage.tsx#L111):** `RobotViewer` is displayed regardless of the tab. If it were
inside the `tab === ... ?` condition, switching tabs would remove it from the page, run its cleanup and destroy the scene.
Only its width changes. Inside, a `ResizeObserver` notices the new size and adjusts the renderer.

### 5.3 [`useRobotBridge.ts`](hooks/useRobotBridge.ts): the data source

The hook has no JSX and draws nothing. It has three parts.

**a. Connecting and reconnecting** ([lines 76-121](hooks/useRobotBridge.ts#L76)). A WebSocket reports events through
functions that you assign to it:

```ts
const connect = () => {
  if (disposed) return;
  setStatus('connecting');
  ws = new WebSocket(wsUrl);

  ws.onopen = () => setStatus('connected');
  ws.onmessage = (event) => { /* b. below */ };
  ws.onclose = () => {
    ws = null;
    if (disposed) return;                                 // we closed it ourselves: stop here
    setStatus('disconnected');
    reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);   // otherwise retry in 2 s
  };
  ws.onerror = () => undefined;
};
```

This is why you can start the bridge after opening the page, or restart it: the page keeps retrying every 2 s. `disposed`
is what stops that loop once you leave the page.

**b. Receiving messages** ([lines 83-111](hooks/useRobotBridge.ts#L83)). Each message is JSON text. The code parses it,
then acts according to `type`:

| `type` | The hook does | Stored in | Causes a redraw? |
|---|---|---|---|
| `hello` | Checks the protocol version, reads the model revision | State | Yes |
| `description_changed` | Reads the new model revision | State | Yes |
| `joints` | Stores the sample, notes the arrival time | Ref | No |
| `monitor` | Stores the status, notes the arrival time | Ref | No |
| `monitor_config` | Stores the config | State | Yes |

The pattern is clear from the table: rare messages go in state, and frequent ones go in refs. Unknown types are ignored on
purpose, so an updated bridge can add new messages without breaking an older frontend.

**c. The UI timer** ([lines 124-139](hooks/useRobotBridge.ts#L124)). This connects the two speeds. Every 200 ms it:

1. Decides whether the data is still live. If no joints have arrived for 2.5 s, `jointsLive` becomes false. The bridge's
   1 Hz keep-alive is what lets the page tell "the robot is standing still" apart from "the data stopped".
2. Copies the latest joints and monitor status from the refs into state, which redraws the table and the panel.
3. Adds one point to the history for the graph, and removes points older than 60 s. It stores `null` when there is no valid
   data, so the graph shows a gap instead of a false zero.

### 5.4 [`client/types/robotBridge.ts`](../../client/types/robotBridge.ts): the message contract

This file is only types, plus a few constants. It is the best place to look when you want to know what data is available.
For example, `BridgeMonitorMessage` lists all fields of the monitor status.

Each `Bridge...Message` interface must match the JSON written by
[`ft_web_bridge_node.cpp`](../../../theia_ros2_ws/src/ft_workcell_robotics/ft_web_bridge/src/ft_web_bridge_node.cpp).
`MaybeNumber` exists because JSON cannot represent infinity or NaN, so the bridge sends `null` for those.

### 5.5 [`RobotViewer.tsx`](RobotViewer.tsx): the 3D view

The JSX is tiny: an empty `<div>` and one button. React knows nothing about the canvas placed in that `<div>`: the code adds
it by hand, and from then on three.js controls it. CSS greys it out when `live` is false.

**Scene setup** ([line 81](RobotViewer.tsx#L81)) creates the standard three.js objects, once:

| Object | Role | Compared to RViz |
|---|---|---|
| `Scene` | Holds everything that exists in the 3D world | The world |
| `PerspectiveCamera` | The viewpoint | The view |
| `WebGLRenderer` | Draws the scene on a `<canvas>` using the GPU | The render panel |
| `OrbitControls` | Rotate, pan and zoom with the mouse | Orbit view controller |
| `HemisphereLight`, `DirectionalLight` | Lighting; without it, the robot would be black | |
| `GridHelper` | The floor grid | Grid display |

**ROS and three.js axes** ([line 105](RobotViewer.tsx#L105)). ROS has Z pointing up, and three.js has Y pointing up. Instead
of converting each coordinate, everything from ROS goes inside one group rotated by -90° around X:

```ts
const rosRoot = new THREE.Group();
rosRoot.rotation.x = -Math.PI / 2;
```

Inside `rosRoot`, you can use normal ROS coordinates. Like a TF frame, the parent's transform applies to all its children.

**The render loop** ([lines 129-143](RobotViewer.tsx#L129)). `requestAnimationFrame(loop)` asks the browser to run `loop`
just before the next screen refresh. Since `loop` asks for itself again each time, it keeps running:

```ts
const loop = () => {
  const robot = robotRef.current;
  const sample = jointsRef.current;
  if (robot && sample && sample.seq !== appliedSeqRef.current) {     // is there a new sample?
    sample.names.forEach((name, i) => {
      const value = sample.positions[i];
      if (value !== null && value !== undefined) robot.setJointValue(name, value);
    });
    appliedSeqRef.current = sample.seq;
  }
  overlay.update(monitorRef.current);    // the monitor's drawings
  controls.update();                     // mouse movement
  renderer.render(scene, camera);        // draw the frame
  raf = requestAnimationFrame(loop);     // again at the next refresh
};
```

`robot.setJointValue` comes from the `urdf-loader` library. The robot object is a tree of joints and links, built from the
URDF, so setting a joint's value moves everything below it.

**Loading the model** ([lines 169-254](RobotViewer.tsx#L169)) follows these steps:

1. If `descriptionRev` is 0, the bridge has no URDF yet, so report `idle` and stop.
2. Report `loading`, then `fetch` the URDF text.
3. Create a `URDFLoader` and give it `loadMeshCb`, the function it calls for each mesh in the URDF.
4. For each mesh, build a URL for the bridge, and load it using the STL or Collada loader depending on its extension:

   ```ts
   const meshUrl = (uri: string) => `${bridgeUrl}/mesh?uri=${encodeURIComponent(uri)}`;
   ```

   `encodeURIComponent` makes the `package://...` text safe to place in a URL. The bridge turns it back into a file path.
5. `loader.parse(urdf)` builds the robot tree. If there is an older robot, it is removed and its GPU memory is released.
6. Meshes finish loading later, at unpredictable times. The `pending` counter and the `maybeReady()` function report `ready`
   only when parsing is done **and** no mesh is still in progress. A missing mesh does not fail everything: it increases
   `meshErrors`, and the badge shows "loaded, N meshes missing".
7. Finally, `appliedSeqRef` is reset so the current pose gets applied to the new robot, and `fitView()` adjusts the camera.

**Other things you will notice:**

- `onModelStateRef` ([line 77](RobotViewer.tsx#L77)) keeps the latest version of the callback in a ref. The loading effect can
  then call it without listing it as a dependency, so a new callback never causes the robot to reload.
- `dispose()` ([line 38](RobotViewer.tsx#L38)) frees GPU memory by hand. JavaScript frees normal memory automatically, but not
  GPU memory, and three.js needs to be told explicitly.
- `fitView` ([line 257](RobotViewer.tsx#L257)) calculates a sphere around the robot and moves the camera back until it fits.

### 5.6 [`monitorOverlay.ts`](monitorOverlay.ts): drawing monitor data in 3D

This is a plain class with no React in it, because it works at the 60 Hz speed of the render loop. It is created once, in
the scene setup. The rest of the code talks to it through a few methods:

| Method | Called by | When |
|---|---|---|
| `constructor` | Scene setup effect | Once. Creates the groups and three reusable sets of line and markers. |
| `setConfig` | Effect on `monitorConfig` | When the config arrives or changes. Builds the workspace box. |
| `setOptions` | Effect on `overlayOptions` | When a toggle button changes |
| `setRobot` | Model loading | When a model is ready or removed |
| `update` | **Render loop** | **Every frame** |

This shows the usual way React and non-React code work together: React effects push rare changes in through setters, and
the fast loop handles the rest.

**[`update()`](monitorOverlay.ts#L341)** must be cheap, since it runs on every frame. So it returns immediately unless
something has changed, using the same `seq` idea as the joints. If the data is stale or invalid, it hides the lines and
removes the tints, because old values must never look like live ones. Otherwise it calls `applyStatus`.

**[`applyStatus()`](monitorOverlay.ts#L363)** does the actual drawing:

- **Collision checks:** for each of the three checks (tool–arm, arm–stand, arm self-collision), updates its line, two
  spheres and a distance label in cm, and colours them by level. The label is shown only while the cursor is over its
  line: `updateHover()` measures the cursor's distance to each line on screen, every frame. Objects are reused rather than recreated, to avoid wasting
  time on each update. The label is a `THREE.Sprite` with a canvas texture, redrawn only when its text or colour changes.
- **Workspace:** colours the box by level, and marks the worst point if there is a warning.
- **Link tints:** makes flagged links glow in the warning colour, through `applyTints`.

**[`linkMaterials()`](monitorOverlay.ts#L462)** handles a subtle problem. Links may share a single material, so changing it
would tint all of them. Each link therefore gets its own copy the first time it is tinted. It also looks only at the link's
own visuals, because the child links are nested below it, and including them would tint the rest of the arm.

**Hulls** ([`buildHulls`](monitorOverlay.ts#L504)) are the collision shapes. They are downloaded only when you first enable the
toggle. `syncHulls` moves them with the links on each frame.

### 5.7 [`MonitorPanel.tsx`](MonitorPanel.tsx): the Monitor tab

It is the longest file, but also the simplest: it mostly formats numbers. It is a set of small components:

| Component or function | Line | Draws |
|---|---|---|
| `fixed`, `cm` | [69](MonitorPanel.tsx#L69) | Format a number, showing `—` when there is none |
| `marginLevel` | [78](MonitorPanel.tsx#L78) | Decides ok, warn or critical from thresholds |
| `LevelChip` | [85](MonitorPanel.tsx#L85) | Coloured "OK", "warning" or "critical" label |
| `Section` | [95](MonitorPanel.tsx#L95) | A titled block, with its contents passed as `children` |
| `Stat` | [116](MonitorPanel.tsx#L116) | One label and value |
| `MarginBar` | [129](MonitorPanel.tsx#L129) | A thin bar with a warning mark |
| `MinDistanceTrace` | [170](MonitorPanel.tsx#L170) | The 60 s graph |
| `MonitorPanel` | [315](MonitorPanel.tsx#L315) | The whole panel, built from the above |

**`children`** is a special prop containing whatever you place between a component's tags:

```tsx
<Section title={t('robot.title')} level={status.levels.robotState}>
  <div>this div is what Section receives as "children"</div>
</Section>
```

**The graph is SVG**, a format for drawing shapes that can be written directly in JSX. `MinDistanceTrace` converts the history
into a path string: `M` moves the pen, `L` draws a line to a point. A `null` distance lifts the pen, which produces the gap.
Mouse movement sets `hoverX`, and the second `useMemo` finds the nearest point to show its value.

**Lookup tables** at the top of the file map a level to a colour, a text key and an icon. For example:

```ts
const levelTone: Record<MonitorLevelValue, Tone> = {
  [MonitorLevel.unknown]: 'idle',
  [MonitorLevel.ok]: 'ok',
  // ...
};
```

`[MonitorLevel.ok]` in square brackets means "use the value of this expression as the key", so the key here is `1`.

### 5.8 [`statusUi.tsx`](statusUi.tsx): shared pieces

This file holds the `Badge` component (see section 3.1) and the colour classes for each `Tone`, so that the page and the
panel look the same. `RobotViewerPage` already imports `MonitorPanel`, so keeping these pieces in their own file means
`MonitorPanel` never has to import from `RobotViewerPage`.

---

## 6. Changing and debugging things

### 6.1 Running it

```bash
cd theia_frontend
npm install          # first time only, or after package.json changes
npm run dev          # http://localhost:50300/en/robot-viewer
npm run typecheck    # checks all types without running anything
```

When you save a file, the browser updates by itself. Changes to `.env.local` need a restart of `npm run dev`. To start the
ROS side, follow [the bridge README](../../../theia_ros2_ws/src/ft_workcell_robotics/ft_web_bridge/README.md). The monitor
has [its own README](../../../theia_ros2_ws/src/ft_workcell_robotics/ft_motion_monitor/README.md).

### 6.2 Seeing what is happening

Press `F12` in the browser to open the developer tools.

| I want to see... | Where |
|---|---|
| **The raw messages from the bridge** | Network tab, filter by `WS`, click `ws`, open `Messages`. Reload the page if the list is empty. |
| URDF and mesh requests, and their errors | Network tab, filter by `Fetch/XHR` or search for `mesh` |
| Warnings and errors | Console tab, e.g. `RobotViewer: cannot load mesh ...` |
| The value of a variable | Add `console.log('joints', msg);` in the code and watch the Console tab |
| Whether the bridge works, without the frontend | `curl localhost:9091/health` |

Remove your `console.log` lines afterwards. One inside `ws.onmessage` prints dozens of lines per second.

The [bridge README](../../../theia_ros2_ws/src/ft_workcell_robotics/ft_web_bridge/README.md) has a table of common symptoms and
their causes, such as a badge staying red.

### 6.3 Recipe: show a value the bridge already sends

Example: the workspace closing speed. `status.workspace.closingSpeed` is listed in `robotBridge.ts`, but it is not displayed.

1. In [`MonitorPanel.tsx`](MonitorPanel.tsx#L395), add a `Stat` next to the others in the workspace section:

   ```tsx
   <Stat label={t('workspace.closingSpeed')} value={fixed(status.workspace.closingSpeed, 3)} unit="m/s" />
   ```

2. Add `"closingSpeed": "Closing speed"` under `robotViewer.monitor.workspace` in **all five** files in `locales/`.
3. Save, and look at the page.

### 6.4 Recipe: add a field to an existing message

1. **C++:** add the field to the JSON in `ft_web_bridge_node.cpp`, and rebuild the package.
2. **TypeScript:** add it to the matching interface in `robotBridge.ts`.
3. **Display:** use it in the component, as in the recipe above.

If you skip step 2, `npm run typecheck` reports an error at step 3, which is what you want. The reverse mistake is silent:
a misspelled name in step 2 makes the value always `undefined`.

### 6.5 Recipe: add a new message type

1. **C++:** send it from the bridge, with its own `"type"`.
2. **`robotBridge.ts`:** add an interface, and add it to the `BridgeMessage` union.
3. **`useRobotBridge.ts`:** add a `case` in the `switch`. Then choose where it goes:
   - **Rare, shown as text:** `useState`.
   - **Fast, read by the render loop:** `useRef`, plus a copy into state in `uiTimer` if text also shows it.
4. **Still in the hook:** add it to the `RobotBridgeState` interface and to the `return { ... }`.
5. **`RobotViewerPage.tsx`:** read it from `bridge.yourValue`, and pass it to whichever component needs it as a prop.

### 6.6 Recipe: add a toggle for a new 3D overlay

1. Add a field to `MonitorOverlayOptions` in [`monitorOverlay.ts`](monitorOverlay.ts#L15).
2. Run `npm run typecheck`: it lists the places that now need a value, `DEFAULT_OVERLAYS` and `overlaySwatch` in
   `RobotViewerPage.tsx`, and the default `options` inside the class.
3. Add an entry to `overlayToggles` in [`RobotViewerPage.tsx`](RobotViewerPage.tsx#L73). The button then appears by itself.
4. Add its label to all five locale files.
5. Use `this.options.yourField` in `MonitorOverlay` to draw, and create the three.js objects in its constructor or a builder.

### 6.7 Common mistakes

| Symptom | Likely cause |
|---|---|
| You changed a value, and the screen did not update | You changed a ref or a local variable, or modified an object in place. Use the state setter with a new object. |
| A value inside a timer or callback never changes | Stale closure. Use the function form of the setter, or read from a ref. |
| The robot disappears when something changes | A dependency of the scene effect changed, or `RobotViewer` was placed inside a condition. |
| Things run twice in development | Strict Mode, which is normal (section 4.4). |
| A raw key such as `robotViewer.model.xyz` appears on the page | The key is missing from the locale file of that language. |
| `Hooks can only be called inside...` or an error about hook order | A hook is inside a condition or loop, after an early return, or the file lacks `'use client'`. |
| A field is always `undefined` | The name in `robotBridge.ts` differs from the JSON. Compare it with the raw messages in the Network tab. |

---

## 7. Glossary

| Term | Meaning |
|---|---|
| **Bridge** | The ROS node `ft_web_bridge`, which makes ROS data available to browsers |
| **Canvas** | A page element for free drawing. three.js renders into one. |
| **Client component** | A component that runs in the browser (`'use client'`) |
| **Closure** | A function together with the outer variables it keeps access to |
| **Component** | A function that returns what to display |
| **CORS** | The browser rule that controls HTTP access to another address. It is why the bridge has `allowed_origin`: the page (port 50300) and the bridge (port 9091) count as different addresses. |
| **Dependency array** | The `[a, b]` at the end of `useEffect` or `useMemo`: when to run again |
| **Effect** | Code that runs after rendering, to work with things outside React |
| **Hook** | A `use...` function that gives a component a React feature |
| **JSON** | A text format for data. All WebSocket messages here use it. |
| **JSX / TSX** | The HTML-like syntax in component code, and the file type containing it |
| **Mount / unmount** | A component appearing on the page, and leaving it |
| **Next.js** | The framework around React. It provides folder-based URLs and the server. |
| **Prop** | An input passed from a parent component to a child |
| **Ref** | A box created by `useRef`, whose contents survive re-renders without causing them |
| **Render** | React calling your component function to find out what to display |
| **State** | A value remembered by React. Changing it causes a re-render. |
| **Stale closure** | A function still seeing an old value, because it was created during an earlier render |
| **Tailwind** | The CSS library behind the `className` strings |
| **three.js** | The JavaScript library for 3D graphics |
| **WebGL** | The browser's interface to the GPU, used by three.js |
| **WebSocket** | A connection that stays open, so the server can keep sending messages |

### Going further

- [React: Learn](https://react.dev/learn): the official tutorial. "Managing State" and "Escape Hatches" cover what this guide uses.
- [TypeScript handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
- [three.js manual](https://threejs.org/manual/)
- Design of this viewer and its message contract: `Unipi_FT_Obsidian_Vault/03_robot_3d_viewer_design.md`
- How the motion monitor works: [`docs/16-motion-monitor.md`](../../../docs/16-motion-monitor.md)
