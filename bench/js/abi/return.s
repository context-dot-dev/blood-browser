.intel_syntax noprefix
# return stub: rsi=result. rax stands behind our own Frame: ours is at -56,
# the caller's at -112.
mov rax,[r9+24]
cmp rax,1
jbe fail
cmp rax,[rsp+24]
ja fail
imul rax,rax,56
add rax,[rsp+16]
cmp DWORD PTR [rax-24],0
jne constructed
flags_ok:
# The caller continues natively only in the realm we are in: control word
# 15 and everything its code embeds belong to that realm.
mov r10d,[rax-76]
cmp r10,[r9+120]
jne fail
mov r10d,[rax-48]
cmp r10,[r9+48]
jne fail
mov r10d,[rax-100]
.ifdef PAGED
cmp r10,[r9]
jae fail
mov r11d,r10d
shr r11d,6
add r11,[r9+280]
add r10,[r9+r11*8]
mov r11,[r9+r10*8]
.else
cmp r10,[r9+360]
jae page
add r10,[r9+352]
mov r11,[r9+r10*8+512]
found:
.endif
test r11,r11
jz fail
mov r10d,[rax-40]
cmp r10,[r9+40]
ja fail
cmp r10d,[rax-32]
jbe fail
mov [r9+32],r10
cmp DWORD PTR [rax-56],-1
jne window
no_window:
shl r10,3
sub rdi,r10
mov r10d,[rax-32]
mov [rdi+r10*8],rsi
mov r10d,[rax-96]
lea rdi,[rdi+r10*8]
dec QWORD PTR [r9+24]
inc QWORD PTR [r9+80]
jmp r11
window:
# After a tail call our registers began lower than they do now.
mov r10d,[rax-56]
mov [r9+32],r10
mov r10d,[rax-40]
jmp no_window
constructed:
cmp DWORD PTR [rax-24],2
jne fail
# A constructor that gives its object unless it returns one: bit 1 of the
# last descriptor word, never set for a derived one.
mov r10d,[rax-36]
cmp r10,[r9+272]
jae fail
mov r11,[r9+264]
add r11,r10
mov r11,[r9+r11*8]
test r11,r11
jz fail
test BYTE PTR [r9+r11*8+56],2
jz fail
mov r10,rsi
shr r10,48
cmp r10d,0xfffb
je flags_ok
mov rsi,[rdi+16]
jmp flags_ok
.ifndef PAGED
page:
cmp r10,[r9]
jae fail
mov r11d,r10d
shr r11d,6
add r11,[r9+280]
add r10,[r9+r11*8]
mov r11,[r9+r10*8]
jmp found
.endif
fail:
# The launcher consumed the target on entry. Return the value in
# its place, without another register lookup on the way out.
mov [r9+96],rsi
mov eax,[r9+104]
shl rax,32
or rax,r8
ret
