### Fixed

- Cancel plan and Delete at the period end now work while a plan downgrade waits. Before, they failed with a payment service error, and the plan renewed.
- Storage that you buy while a plan downgrade waits now stays after the renewal. Before, the renewal removed it.
- A saved provider key or chat app key that the computer cannot decrypt no longer makes the other saved keys unavailable, and a new save no longer removes it.
- When the disk refuses to read the saved keys at the start, a new save no longer replaces the file with only the new key.
- A sensitive environment variable of a provider needs a value again after you rename it. Before, the save deleted the saved value and showed the variable as saved.
