// Replace with your actual backend URL
export const BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';

export const METADATA_WS_URL = process.env.NEXT_PUBLIC_METADATA_WS_URL || 'ws://localhost:8000/ws';

// ROS node ft_web_bridge (robotics container): robot description + meshes over HTTP, live joints over
// WebSocket (same host/port, path /ws). Read-only. See ft_workcell_robotics/ft_web_bridge.
export const ROBOT_BRIDGE_URL = (process.env.NEXT_PUBLIC_ROBOT_BRIDGE_URL || 'http://localhost:9091').replace(/\/+$/, '');

// Your credentials from application.yml
const USER = 'SuperAdminFt';
const PASS = 'ChangeIsGood1!';

// Create the Basic Auth Header
// We use btoa() to encode credentials to Base64
export const AUTH_HEADER = {
  'Authorization': `Basic ${btoa(`${USER}:${PASS}`)}`,
  'Content-Type': 'application/json',
};

// Credentials for STOMP (WebSocket)
export const STOMP_CREDS = {
  login: USER,
  passcode: PASS,
};
