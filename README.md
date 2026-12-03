# Taka Total Checker

Checks a CVAT export to see whether the amount in each image's file name (for example `..._170tk_...jpg`) matches the sum of that image's `note_*` labels.
It lists mismatches in a table and lets you download them as a CSV file.

Everything runs in your browser, so no files are ever uploaded.

## Use it
1. In CVAT, open the task or job and choose **Export dataset**.
2. Set the format to **CVAT for images 1.1** and turn **Save images** off.
3. Download the zip from the **Requests** page.
4. Drop the zip onto the page.

## Host on GitHub Pages
1. Create a new repository and add `index.html` (and this README) to it.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, set Source to **Deploy from a branch**, set Branch to `main`, set the folder to `/ (root)`, and click **Save**.
4. After about a minute, the site will be live at `https://<your-username>.github.io/<repo-name>/`.

## Status meanings
| Status | Meaning |
|---|---|
| OK | The note total equals the amount in the file name |
| MISMATCH | The note total is different (see the Diff column) |
| NO NOTES | The image has no `note_*` boxes |
| NO AMOUNT | The file name has no `<number>tk` / `<number>taka` |
| Label issue | A `num_X` or `text_num_X` box has no matching `note_X`, or there are more than 3 `num_X` / 1 `text_num_X` per `note_X` (both limits scale with the number of notes) |

You can change the label and file-name patterns under **Advanced** on the page.
