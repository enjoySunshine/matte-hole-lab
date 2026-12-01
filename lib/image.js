'use strict'

/*!
 * Canvas - Image
 * Copyright (c) 2010 LearnBoost <tj@learnboost.com>
 * MIT Licensed
 */

/**
 * Module dependencies.
 */

const bindings = require('./bindings')
const Image = module.exports = bindings.Image
const util = require('util')
const { resolveObjectURL } = require('node:buffer')

const { GetSource, SetSource } = bindings

Object.defineProperty(Image.prototype, 'src', {
  /**
   * src setter. Valid values:
   *  * `data:` URI
   *  * Node.js object URL
   *  * Local file path
   *  * HTTP or HTTPS URL
   *  * Buffer containing image data (i.e. not a `data:` URI stored in a Buffer)
   *
   * @param {String|Buffer} val filename, buffer, data URI, URL
   * @api public
   */
  set (val) {
    const onerror = err => {
      if (typeof this.onerror === 'function') {
        this.onerror(err)
      } else {
        throw err
      }
    }

    if (typeof val === 'string') {
      if (/^\s*data:/.test(val)) { // data: URI
        const commaI = val.indexOf(',')
        // 'base64' must come before the comma
        const isBase64 = val.lastIndexOf('base64', commaI) !== -1
        let content = val.slice(commaI + 1)

        if (isBase64) {
          content = Buffer.from(content, 'base64')
        } else if (content.includes('%')) {
          // Percent-encoded ("urlencoded") bodies describe raw bytes. Decode
          // byte by byte rather than via decodeURIComponent, which assumes
          // UTF-8 and rejects binary bytes such as %FF; a base64 body and a
          // percent-encoded body of the same bytes must open as the same
          // image instead of the percent one failing into a 0x0 decode.
          const bytes = Buffer.alloc(content.length)
          let out = 0
          for (let i = 0; i < content.length; i++) {
            const ch = content.charCodeAt(i)
            if (ch === 0x25 && i + 2 <= content.length - 1) {
              const hex = content.slice(i + 1, i + 3)
              if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
                bytes[out++] = parseInt(hex, 16)
                i += 2
                continue
              }
              onerror(new URIError('URI malformed'))
              return
            }
            // Unescaped characters only make sense as their single byte
            bytes[out++] = ch & 0xff
          }
          content = bytes.subarray(0, out)
        } else {
          // Plain textual body, e.g. an inline SVG data URL
          content = Buffer.from(content, 'utf8')
        }

        setSource(this, content, val)
      } else if (/^\s*blob:nodedata:/.test(val)) { // Node.js object URL
        const blob = resolveObjectURL(val)
        if (!blob) {
          onerror(new Error('Invalid object URL'))
          return
        }

        blob.arrayBuffer()
          .then(data => {
            setSource(this, Buffer.from(data), val)
          })
          .catch(onerror)
      } else if (/^\s*https?:\/\//.test(val)) { // remote URL
        fetch(val, {
          method: 'GET',
          headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/102.0.0.0 Safari/537.36' }
        })
          .then(res => {
            if (!res.ok) {
              throw new Error(`Server responded with ${res.status}`)
            }
            return res.arrayBuffer()
          })
          .then(data => {
            setSource(this, Buffer.from(data))
          })
          .catch(onerror)
      } else { // local file path assumed
        setSource(this, val)
      }
    } else if (Buffer.isBuffer(val)) {
      setSource(this, val)
    } else {
      const err = new Error('Invalid image source')
      onerror(err)
    }
  },

  get () {
    // TODO https://github.com/Automattic/node-canvas/issues/118
    return getSource(this)
  },

  configurable: true
})

// TODO || is for Node.js pre-v6.6.0
Image.prototype[util.inspect.custom || 'inspect'] = function () {
  return '[Image' +
    (this.complete ? ':' + this.width + 'x' + this.height : '') +
    (this.src ? ' ' + this.src : '') +
    (this.complete ? ' complete' : '') +
    ']'
}

function getSource (img) {
  return img._originalSource || GetSource.call(img)
}

function setSource (img, src, origSrc) {
  SetSource.call(img, src)
  img._originalSource = origSrc
}
