# 用于宣传片桌面录制的真实终端片段：真的执行 node demo/check.mjs
# 启动后先等 6 秒（录制开始后再出现命令与输出），结束前停留 20 秒。
$Host.UI.RawUI.WindowTitle = '交账 · 真实终端演示'
chcp 65001 | Out-Null
Clear-Host
Start-Sleep -Seconds 6
Write-Host 'PS C:\Users\Administrator\Desktop\dsh\dsh-reconcile> ' -NoNewline -ForegroundColor DarkGray
Write-Host 'node demo/check.mjs' -ForegroundColor Green
Start-Sleep -Milliseconds 500
node demo/check.mjs
Write-Host ''
Write-Host 'PS C:\Users\Administrator\Desktop\dsh\dsh-reconcile> ' -NoNewline -ForegroundColor DarkGray
Start-Sleep -Seconds 20
