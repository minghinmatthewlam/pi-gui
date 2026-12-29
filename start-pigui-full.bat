@echo off
rem Double-click launcher for full access: cloud providers stay visible and
rem host permissions are available. start-pigui.bat itself stays local-only
rem on purpose (see AGENTS.md: the local-only default is a product contract).
call "%~dp0start-pigui.bat" --full
