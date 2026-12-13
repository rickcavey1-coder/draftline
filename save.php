<?php
// Optional: saves a handoff snapshot (.md + .json) on your cPanel host.
// Setup: copy config.example.php -> config.php and set a long random token,
// then set saveEndpoint: "save.php" in config.js. Serve over HTTPS.
header('Content-Type: application/json');
header('X-Content-Type-Options: nosniff');

function fail($code, $msg) { http_response_code($code); echo json_encode(['ok' => false, 'error' => $msg]); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
$cfgFile = __DIR__ . '/config.php';
if (!is_file($cfgFile)) fail(500, 'config.php missing');
$cfg = require $cfgFile;
$token = $cfg['token'] ?? '';
$sent = $_SERVER['HTTP_X_DRAFTLINE_TOKEN'] ?? '';
if (strlen($token) < 16 || !hash_equals($token, $sent)) fail(401, 'bad token');

$raw = file_get_contents('php://input', false, null, 0, 16 * 1024 * 1024 + 1);
if ($raw === false || strlen($raw) > 16 * 1024 * 1024) fail(413, 'too large');
$body = json_decode($raw, true);
if (!is_array($body) || !isset($body['markdown'], $body['payload'], $body['sessionId'])) fail(400, 'bad payload');
if (!preg_match('/^dl_\d{10,16}_[a-z0-9]{3,12}$/', $body['sessionId'])) fail(400, 'bad session id');

$dir = __DIR__ . '/snapshots';
if (!is_dir($dir) && !mkdir($dir, 0750, true)) fail(500, 'cannot create snapshots dir');
// Block web access to saved notes; read them via cPanel File Manager / SFTP.
@file_put_contents($dir . '/.htaccess', "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");

$id = $body['sessionId'];
file_put_contents("$dir/$id.md", (string)$body['markdown']);
file_put_contents("$dir/$id.json", json_encode($body['payload'], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
echo json_encode(['ok' => true, 'id' => $id]);
