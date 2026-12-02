@echo off
REM Scrapes DIFC from this PC (difc.com blocks GitHub's servers) and saves the events to Airtable
REM through the same webhook GitHub uses. events.json on the site refreshes at the next GitHub scrape
REM (Mon/Thu 1AM UTC). Scheduled by Windows Task Scheduler: "Conferix DIFC scrape".
cd /d "%~dp0.."
if not exist scrapers\logs mkdir scrapers\logs
echo ==== %DATE% %TIME% ==== >> scrapers\logs\difc-local.log
node scrapers\run-all.js --only difc >> scrapers\logs\difc-local.log 2>&1
