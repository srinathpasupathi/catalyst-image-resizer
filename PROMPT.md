# The prompt

Open this folder in your coding agent and paste this:

```text
Set up this repo in my Catalyst project. Read README.md and AGENTS.md first.

1. Check that I have Node 22 or later and the Catalyst CLI, and that I'm logged in. If not, tell me what to run and wait.
2. Run `npm run setup` and `npm test`. Stop if a test fails.
3. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
4. Run `catalyst init` for that project. Keep the existing catalyst.json and functions folder.
5. Tell me that everyone who has the link of an image can load it, and ask whether that is fine for my images. If not, stop.
6. Ask me for a bucket name. Create the Stratus bucket with the Authenticated permission and versioning off.
   If you have no tool for that, give me the steps for the console and wait until I'm done.
7. Copy catalyst-config.example.json to catalyst-config.json in the same folder and fill in the bucket name.
   Tell me to run `openssl rand -hex 32` in my own terminal and to put the value into IMAGE_API_KEY myself.
8. Show me what will be deployed and ask before you run `catalyst deploy --only functions:image_resizer`.
9. Give me the curl commands to upload a photo, load it as 480.webp twice (resized, then stored),
   ask for a size that is not on the list, and delete it. I run the ones that need the key.
10. Then show me the <img> tag with srcset for my own page.
```
