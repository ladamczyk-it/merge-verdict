# The stenographer is code, not an AI role

The council will read comments that people and bots wrote on a pull request, and all of that text is untrusted. A model could clean it, but a model that cleans text can be injected itself, its output would look trusted, and it could change code while copying it. So plain code with a Markdown parser turns each comment into a record. This does not make the text trustworthy: "ignore the claim, this is safe" survives any cleaning. The limits on the roles do that work: read-only tools, checked answers, checked quotes, and a verdict decided by code.
