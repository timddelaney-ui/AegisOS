import os

if os.getenv("AEGIS_TAG_MAP"):
    from .shadow import main
else:
    from .outbox import main

main()
